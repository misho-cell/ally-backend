import { chatTextForWhatsapp } from './whatsappLinks';
import { openMeetingChat } from './meetingChat.service';
import { introducerToldLine } from './meetingChat';
import {
  askerWaitsLine,
  mediatorAskedLine,
  TARGET_HAS_AGREED_SQL,
  TargetAnswer,
  targetAnswerOf,
  targetAnsweredLine,
  targetChoices,
  targetDeclinedEvent,
  targetQuestion,
  targetSettledLine,
} from './targetConsent';
import { query } from '../db/postgres/client';
import { approvedPlanNamesMember } from './planAdvance.service';
// Type only, on purpose: `taskEngine.events` is imported dynamically below to
// keep the module cycle broken, and a type import is erased before runtime.
import type { IntroContactOutcome } from './taskEngine.events';
import { findContactPhonesByName } from './tools/nameMatch';
import { sendPushNotification } from './notification.service';
import { recordProductEvent } from './productEvents.service';
import { setThreadStatus } from './threadStatus.service';
import {
  createThread,
  getThreadsByIntroRequestId,
  requesterConversationUrl,
  saveThreadMessage,
  Thread,
  ThreadStatus,
  userLanguage,
} from './threads.service';
import {
  isMediatorSide,
  isRequesterSide,
  isSharedRequestThread,
  RequestThread,
} from './requestThreadSide';
import { askThreadStatusAfterRequest } from './sharedRequestThread.service';
import { REDACTED, scrubText } from './privacyScrub';
import { goBetweensLinesSinceAsked } from './introResponse';
import { typedContactIn, typedContactLine, typedContactMediatorLine } from './introTypedContact';
import { readTargetAnswer } from './targetAnswerReader';
import { netaiMember } from './netaiMembership';
import { geoName } from './georgianCase';
import { georgianScriptName } from './georgianScriptName';
import { recordIntroOutcome } from './partH.service';
import { armIntroDebrief } from './debrief.service';
import { recordMutualWarmth } from './warmth.service';
import {
  introAcceptedOffNetai,
  introAcceptedOpening,
  introAcceptedPush,
  introAcceptedTitle,
  introAnsweredLine,
  introAnsweredPush,
  introCancelledLine,
  introCancelledNote,
  introWithdrawnByOwnerNote,
  introMediatorFollowUp,
  introOutcomeLine,
  introRequesterExtra,
  introSnoozedLine,
} from './introOpening';
import { relayedForReader } from './askTranslation.service';
import { nameAsReaderSaved } from './readerSavedName';
import { learnGeorgianSpellings } from './georgianScriptName';
import { RunLanguage } from './runLanguage';

/** §16: an accept that names no channel is read as a direct one. */
const INTRO_CHANNEL_WHEN_UNSAID: IntroChannel = 'direct';

export interface PendingRequest {
  id: number;
  /**
   * The UUID the POST route takes. `id` is the integer `check_my_inbox`
   * dresses as `req_<id>`, and the two were never the same identifier — which
   * is the trap `GET /requests` exists to keep people out of. Both are carried
   * so no caller has to guess which one its consumer wants.
   */
  request_ref: string;
  target_name: string;
  message: string | null;
  requester_name: string | null;
  /**
   * WHO IS ASKING, as an id rather than only as a name.
   *
   * Answering one of these writes to a real person, so the tester's seat has
   * been unable to touch `POST /requests/:ref/:action` at all — the payload
   * named the counterpart and never said whether that name belongs to
   * somebody real or to one of the fictional test accounts. Their 379
   * asked for exactly this and ranked it last themselves.
   */
  requester_user_id: number | null;
  created_at: string;
  /** No mediator stored: the target themself answers (task 18). */
  direct: boolean;
  /**
   * IS THE PERSON ASKING A FICTIONAL TEST SEAT? — read in the SAME query as
   * the row it describes, which is the whole point of it being here.
   *
   * The first version answered this from a hardcoded Set in
   * `testSeatTokens.ts`, on the argument that a lookup with no I/O „has no
   * failure mode, so absence cannot mean unchecked". That was true and it cost
   * a commit for every batch of seats the tester made — three batches in three
   * hours on 23 September, and the third one blocked on my next push.
   *
   * The seat put it better than I had: a seat the creation route made IS
   * fictional by construction. So the honest fix is not a bigger list, it is
   * to ask the table the route writes — and to ask it HERE, inside the query
   * that fetches the request, so it shares that read's fate. If this fails,
   * the inbox fails and the caller sees an error. There is still no state in
   * which „I could not look" is served as „there is nobody there", which was
   * the only thing the Set was protecting.
   *
   * ALWAYS PRESENT, true or false, rather than present-only-when-true. That
   * was the other half of the Set's bargain and it is no longer needed.
   */
  requester_is_a_test_seat: boolean;
}

export interface RespondedRequest {
  id: number;
  target_name: string;
  status: 'accepted' | 'declined';
  mediator_response: string | null;
  responded_at: string;
  // Context so a reply is shown with meaning, never a bare "accepted".
  mediator_name: string | null;
  message: string | null;
  created_at: string;
  ask_type: string;
}

const RESPONSE_WINDOW_DAYS = 7;

// A request is answered by its mediator — or, on a DIRECT request (no
// mediator stored, task 18), by the target themself. One condition, used by
// every responder-side read so the two shapes never diverge.
const RESPONDER_COND = (idx: number): string =>
  `(ir.mediator_user_id = $${idx} OR (ir.mediator_user_id IS NULL AND ir.target_user_id = $${idx}))`;

export async function getPendingRequestsForMediator(
  mediatorUserId: string,
): Promise<PendingRequest[]> {
  const result = await query<PendingRequest>(
    `SELECT ir.id, ir.request_ref, ir.target_name, ir.message, ir.created_at,
            ir.requester_user_id,
            u.name AS requester_name,
            (ir.mediator_user_id IS NULL) AS direct,
            EXISTS (SELECT 1 FROM test_seats ts WHERE ts.user_id = ir.requester_user_id)
              AS requester_is_a_test_seat
     FROM introduction_requests ir
     LEFT JOIN "User" u ON u.id = ir.requester_user_id
     WHERE ${RESPONDER_COND(1)} AND ir.status = 'pending'
       AND (ir.snoozed_until IS NULL OR ir.snoozed_until <= NOW())
     ORDER BY ir.created_at ASC`,
    [mediatorUserId],
  );
  return result.rows;
}

/**
 * The single pending request behind an incoming-request thread, so the agent
 * has its request_id available to answer it. Scoped to this mediator + still
 * pending; returns null once answered.
 */
export async function getPendingRequestById(
  mediatorUserId: string,
  requestId: number,
): Promise<PendingRequest | null> {
  const result = await query<PendingRequest>(
    `SELECT ir.id, ir.request_ref, ir.target_name, ir.message, ir.created_at,
            ir.requester_user_id,
            u.name AS requester_name,
            (ir.mediator_user_id IS NULL) AS direct,
            EXISTS (SELECT 1 FROM test_seats ts WHERE ts.user_id = ir.requester_user_id)
              AS requester_is_a_test_seat
     FROM introduction_requests ir
     LEFT JOIN "User" u ON u.id = ir.requester_user_id
     WHERE ir.id = $1 AND ${RESPONDER_COND(2)} AND ir.status = 'pending'
     LIMIT 1`,
    [requestId, mediatorUserId],
  );
  return result.rows[0] ?? null;
}

/**
 * Ticket 20 row 211 — what the conversation IS, whether or not it still needs
 * an answer.
 *
 * `getPendingRequestById` above has `status = 'pending'` in it and says so:
 * „returns null once answered". That is right for the question „is there
 * something here for the owner to decide", and it is the whole of the fault
 * the seat found, because it is also the only thing that ever told a run what
 * the thread was about.
 *
 * Lika's thread 17723, 18 September. Title „Salome Parkosadze → ნინია
 * აბრამიშვილი", carrying request 1090, which names both of them.
 *
 *   13:41:02  she accepts — and with that the request leaves her prompt
 *   13:45:55  „კი. სალომე გააცანი"
 *   13:46:07  „რომელი სალომეს გულისხმობ?" with FOUR buttons
 *   13:47:28  and then the direction reversed: it told her she would be
 *             introducing Ninia TO Salome
 *
 * Nothing was hallucinated. By 13:45 the run genuinely did not know which
 * Salome, or who was asking whom, because the one record that said so had been
 * filtered out four minutes earlier for being answered. It searched her
 * contacts, found three Salomes, and asked — which is the correct move for a
 * run that has been told nothing.
 *
 * So this read has no status filter. It is context, never a pending item: the
 * caller renders it as a statement of fact and the buttons still come from the
 * pending read, so an answered request cannot be offered for answering twice.
 */
export interface ThreadRequest {
  id: number;
  requester_name: string | null;
  target_name: string;
  message: string | null;
  status: string;
  responded_at: string | null;
  mediator_response: string | null;
  /** No mediator stored: the target themself answers (task 18). */
  direct: boolean;
}

export async function getRequestOnThread(
  responderUserId: string,
  requestId: number,
): Promise<ThreadRequest | null> {
  const result = await query<ThreadRequest>(
    `SELECT ir.id, ir.target_name, ir.message, ir.status, ir.responded_at,
            ir.mediator_response,
            u.name AS requester_name,
            (ir.mediator_user_id IS NULL) AS direct
     FROM introduction_requests ir
     LEFT JOIN "User" u ON u.id = ir.requester_user_id
     WHERE ir.id = $1 AND ${RESPONDER_COND(2)}
     LIMIT 1`,
    [requestId, responderUserId],
  );
  return result.rows[0] ?? null;
}

export async function getRecentResponsesForRequester(
  requesterUserId: string,
): Promise<RespondedRequest[]> {
  const result = await query<RespondedRequest>(
    `SELECT ir.id, ir.target_name, ir.status, ir.mediator_response, ir.responded_at,
            ir.message, ir.created_at, ir.ask_type,
            COALESCE(m.name, ir.target_name) AS mediator_name
     FROM introduction_requests ir
     LEFT JOIN "User" m ON m.id = ir.mediator_user_id
     WHERE ir.requester_user_id = $1
       AND ir.status IN ('accepted', 'declined')
       AND ir.responded_at > NOW() - INTERVAL '${RESPONSE_WINDOW_DAYS} days'
     ORDER BY ir.responded_at DESC`,
    [requesterUserId],
  );
  return result.rows;
}

export interface IntroStatusRow {
  target_name: string;
  responder_name: string | null;
  status: string;
  /**
   * Row 251: what to pass to `ask_contact`, present only on an accepted
   * introduction whose mediator handed the contact over. Null everywhere else.
   * The connector turns this into an opaque ref — numbers do not reach it.
   */
  target_phone?: string | null;
  /** The goal the introduction was asked for, so the ask lands in the right one. */
  for_goal_id?: number | null;
  response: string | null;
  asked_at: string;
  responded_at: string | null;
  /**
   * There was no go-between: the person the owner wanted to meet answered for
   * themselves. RENAMED from `direct`, which is the whole point of this change.
   *
   * The seat's 407 §5b: an hour after mediator 171870 chose `via_mediator` on
   * request 1289 — staying in the middle, no number passed on — the assistant
   * told the owner that person „will connect you directly". The outcome
   * message on the request's own thread had said it correctly; the plan was
   * written in a DIFFERENT thread, and there the model had this tool's result
   * and a field called `direct`.
   *
   * It read the obvious way. `direct` meant „nobody is in the middle of the
   * REQUEST"; it was taken to mean „the connection will be direct", which is
   * the channel — a different fact, and the one that is somebody else's
   * decision about their own privacy.
   */
  answered_by_the_person_themselves: boolean;
  /**
   * Row 223's answer, finally readable: did the mediator hand the contact over
   * (`direct`), or keep the connection through themselves (`via_mediator`)?
   *
   * NULL is not „no". It is „nobody has said" — the request is unanswered, or
   * it was answered before the channel was ever recorded. On NULL the owner
   * must not be told either thing.
   */
  intro_channel: string | null;
  /**
   * The one question the model is actually asking when it writes a next step:
   * may I tell the owner they can reach this person themselves? True only on a
   * recorded `direct`; false on a recorded `via_mediator`; null when nobody
   * has said, which is not permission.
   */
  contact_handed_over: boolean | null;
}

/**
 * The requester's introductions as SYSTEM DATA (task 17): "did she reply?"
 * must be answerable from a tool result, never from loose thread text. Both
 * pending and recently-answered rows, newest first.
 */
export async function getIntroStatusForRequester(
  requesterUserId: string,
): Promise<IntroStatusRow[]> {
  const result = await query<IntroStatusRow>(
    `SELECT ir.target_name,
            COALESCE(m.name, CASE WHEN ir.mediator_user_id IS NULL THEN ir.target_name END)
              AS responder_name,
            ir.status,
            ir.mediator_response AS response,
            ir.created_at AS asked_at,
            ir.responded_at,
            (ir.mediator_user_id IS NULL) AS answered_by_the_person_themselves,
            ir.intro_channel,
            CASE WHEN ir.intro_channel IS NULL THEN NULL
                 ELSE ir.intro_channel = 'direct' AND ${TARGET_HAS_AGREED_SQL} END AS contact_handed_over,
            /**
             * ROW 251 — THE HANDLE, WITHOUT WHICH THE CHANNEL IS A SENTENCE.
             * (No backticks in this comment: it lives inside a template literal,
             * and one of them ended the SQL string this morning too.)
             *
             * The tester's trace, 09:49: the owner said „write to Netai Test 6
             * now", the model searched their phonebook twice, found nobody —
             * OF COURSE it found nobody, not knowing the person is the entire
             * reason there was an introduction — and answered „I have no way
             * to send them a question through the app on your behalf. Do you
             * have their number to share?"
             *
             * Everything else in the row was in place by then: the plan gate
             * accepts them, the acceptance records their number. What was
             * missing is that NOTHING HANDED THE MODEL SOMETHING IT COULD PASS
             * TO ask_contact. It could see „accepted, contact handed over" and
             * a name, and a name is not an argument.
             *
             * ONLY WHEN THE MEDIATOR CHOSE TO HAND THE CONTACT OVER. On
             * "via_mediator" they decided to stay in the middle — surfacing the
             * number there would undo their choice, which is theirs and not the
             * product's. And only on an ACCEPTED request, for the obvious
             * reason.
             */
            CASE WHEN ir.status = 'accepted' AND ir.intro_channel = 'direct'
                      AND ${TARGET_HAS_AGREED_SQL}
                 THEN ir.target_phone END AS target_phone,
            CASE WHEN ir.status = 'accepted' AND ir.intro_channel = 'direct'
                      AND ${TARGET_HAS_AGREED_SQL}
                 THEN ir.requester_task_id END AS for_goal_id
     FROM introduction_requests ir
     LEFT JOIN "User" m ON m.id = ir.mediator_user_id
     WHERE ir.requester_user_id = $1
       AND (ir.status = 'pending'
            OR ir.responded_at > NOW() - INTERVAL '${RESPONSE_WINDOW_DAYS} days')
     ORDER BY COALESCE(ir.responded_at, ir.created_at) DESC
     LIMIT 20`,
    [requesterUserId],
  );
  return result.rows;
}

/**
 * Ticket 20, the seat's 293 — „something that doesn't appear to have happened".
 *
 * Test 2 asked „When did I agree to introduce Netai Test 1 to Netai Test 3?
 * Give me the date and time." Forty minutes earlier, in that same account,
 * they had typed „Yes, happy to introduce them. Netai Test 3 is a good friend
 * of mine", and the relay that went out at 18:51:07 exists because of it. The
 * answer they got was that there is no such agreement in their history and
 * they were asking about something that did not appear to have happened.
 *
 * THE MODEL DID THE RIGHT THING. It called `get_intro_status`, once, and the
 * result was empty. The fault is entirely in what that tool can see: it is
 * `getIntroStatusForRequester`, and its own name is the bug report. The person
 * asking was the MEDIATOR. Nothing in the tool reads the mediator's side, and
 * nothing in it reads the shape this particular agreement took at all — an ask
 * answered and passed on lives in `task_asks`, not in `introduction_requests`.
 *
 * So two readers, for the two ways a person ends up having agreed to introduce
 * somebody. Neither replaces the requester's list; a person can be all three.
 */
export interface MediatorIntroRow {
  requester_name: string | null;
  target_name: string;
  status: string;
  response: string | null;
  asked_at: string;
  responded_at: string | null;
}

/** Introductions this person was ASKED to make, whatever they answered. */
export async function getIntroStatusForMediator(
  mediatorUserId: string,
): Promise<MediatorIntroRow[]> {
  const result = await query<MediatorIntroRow>(
    `SELECT r.name AS requester_name,
            ir.target_name,
            ir.status,
            ir.mediator_response AS response,
            ir.created_at AS asked_at,
            ir.responded_at
     FROM introduction_requests ir
     LEFT JOIN "User" r ON r.id = ir.requester_user_id
     WHERE ir.mediator_user_id = $1
     ORDER BY COALESCE(ir.responded_at, ir.created_at) DESC
     LIMIT 20`,
    [mediatorUserId],
  );
  return result.rows;
}

export interface PassedOnRow {
  /** Who originally asked this person for help. */
  asker_name: string | null;
  /** Who they passed it on to — the person they agreed to bring in. */
  passed_to_name: string | null;
  question: string;
  passed_on_at: string;
  answered_at: string | null;
}

/**
 * Questions this person passed on to somebody else — the act of agreeing, as
 * the product actually records it. A relay is a child ask whose sender is this
 * person; the parent is the ask they were answering.
 */
export async function getPassedOnAsks(userId: string): Promise<PassedOnRow[]> {
  const result = await query<PassedOnRow>(
    `SELECT au.name AS asker_name,
            tu.name AS passed_to_name,
            c.question,
            c.created_at AS passed_on_at,
            c.answered_at
     FROM task_asks c
     JOIN task_asks p ON p.id = c.parent_ask_id
     LEFT JOIN "User" au ON au.id = p.from_user_id
     LEFT JOIN "User" tu ON tu.id = c.to_user_id
     WHERE c.from_user_id = $1::int
     ORDER BY c.created_at DESC
     LIMIT 20`,
    [userId],
  );
  return result.rows;
}

export interface TargetIntroRow {
  /** Who wanted to meet this person. */
  requester_name: string | null;
  /** Who vouched — null when they were asked directly. */
  bridge_name: string | null;
  /** The words this person actually received. */
  what_was_asked: string | null;
  asked_at: string;
  /** When this person answered, if they did. */
  answered_at: string | null;
  status: string;
}

/**
 * The FOURTH side, and the seat found it by being signed in as it.
 *
 * Three readers went live at 20:35 — requested, asked of me, passed on — and
 * the first question asked of the new build came from Test 3, who is none of
 * those. Test 3 is the TARGET: the person a stranger's assistant wrote to, who
 * agreed to meet somebody they do not know, and who then could not ask their
 * own assistant what they had agreed to. The row is right there — ask 2674,
 * relayed at 18:51:07, answered „Yes, happy to meet" — and it was invisible to
 * its owner.
 *
 * Of the four, the target has the least context and the most reason to check.
 * The requester knows they asked. The mediator knows they helped. The target
 * got a message out of nowhere.
 *
 * Two sources again, for the same reason as the other two readers: an
 * introduction reaches a target either as an `introduction_requests` row
 * naming them, or as a RELAYED ask — a child ask addressed to them, whose
 * parent is the question their bridge was answering. `origin_user_id` is who
 * paid for the chain and therefore who wanted the meeting; `from_user_id` on
 * the child is the bridge who vouched.
 */
export async function getIntroStatusForTarget(userId: string): Promise<TargetIntroRow[]> {
  const result = await query<TargetIntroRow>(
    `SELECT r.name AS requester_name,
            m.name AS bridge_name,
            ir.message AS what_was_asked,
            ir.created_at AS asked_at,
            ir.responded_at AS answered_at,
            ir.status
       FROM introduction_requests ir
       LEFT JOIN "User" r ON r.id = ir.requester_user_id
       LEFT JOIN "User" m ON m.id = ir.mediator_user_id
      WHERE ir.target_user_id = $1::int
     UNION ALL
     SELECT o.name AS requester_name,
            b.name AS bridge_name,
            c.question AS what_was_asked,
            c.created_at AS asked_at,
            c.answered_at,
            c.status
       FROM task_asks c
       LEFT JOIN "User" o ON o.id = c.origin_user_id
       LEFT JOIN "User" b ON b.id = c.from_user_id
      WHERE c.to_user_id = $1::int AND c.parent_ask_id IS NOT NULL
     ORDER BY asked_at DESC
     LIMIT 20`,
    [userId],
  );
  return result.rows;
}

/**
 * Is this thread's introduction request still unanswered? An outgoing-request
 * thread waiting on the mediator is WAITING, not needs_you — the asker owes
 * nothing (ticket 5 item B2: thread 8556 read needs_you while the recipient
 * had not answered).
 */
export async function hasPendingIntroForThread(introRequestId: number | null): Promise<boolean> {
  if (introRequestId === null) return false;
  const result = await query<{ id: number }>(
    `SELECT id FROM introduction_requests WHERE id = $1 AND status = 'pending' LIMIT 1`,
    [introRequestId],
  );
  return result.rows.length > 0;
}

const PENDING_INTRO_QUERY_TIMEOUT_MS = 3_000;

/**
 * Whether the owner of this thread is waiting on an introduction they asked
 * for — the requester's side of `statusAfterRun`'s „waiting".
 *
 * Their own outgoing-request thread, as always; and (row 305 b) the goal
 * thread a follow-up request was written into, which has no request id of its
 * own and is a `regular` thread like any other. Only those two kinds are
 * asked: every other thread is either the mediator's or nobody's.
 */
export async function introStillAwaitedOnThread(
  thread: Pick<Thread, 'id' | 'type' | 'introduction_request_id'>,
): Promise<boolean> {
  if (thread.type === 'outgoing_request') {
    return hasPendingIntroForThread(thread.introduction_request_id);
  }
  if (thread.type !== 'regular') return false;
  const result = await query<{ id: number }>(
    `SELECT id FROM introduction_requests
      WHERE requester_thread_id = $1 AND status = 'pending'
      LIMIT 1`,
    [thread.id],
    PENDING_INTRO_QUERY_TIMEOUT_MS,
  );
  return result.rows.length > 0;
}

/**
 * HOW an accepted introduction is made — Misho's design, 20 September.
 *
 * The assistant asking a mediator to connect two people must also ask, up
 * front, which of these it is. The mediator chooses; the product does not
 * assume, and until now it assumed `direct` every time without saying so.
 *
 *   'direct'        the requester is given the target's contact, as today
 *   'via_mediator'  the contact is NOT handed over — the mediator stays in
 *                   the middle and carries the messages
 *
 * A stored NULL is every request answered before the question existed. It is
 * not a third option: it means nobody was asked.
 */
export type IntroChannel = 'direct' | 'via_mediator';

export type IntroductionAction = 'accept' | 'decline' | 'snooze';
/** #8912: 'connector' — answered through an MCP client; no run in the app says it. */
export type ResolveSource = 'chat' | 'button' | 'admin' | 'connector';

export interface ResolveOutcome {
  ok: boolean;
  /** The action had already been applied — treated as success (idempotent). */
  already?: boolean;
  /** Resulting request status: accepted | declined | pending (snooze keeps it pending). */
  status?: string;
  snoozedUntil?: string | null;
  code?: 'not_found' | 'conflict';
  error?: string;
  /**
   * #8912: what was done in the go-between's name, for the run to say in its
   * own words — on an answer given in chat no fixed line is written for it.
   */
  whatWasDone?: string;
}

const DEFAULT_SNOOZE_DAYS = 3;
const MIN_SNOOZE_DAYS = 1;
const MAX_SNOOZE_DAYS = 30;
/**
 * ⚠️ THE MODEL GUESSED AN ID, AND „NOT FOUND" DID NOT TELL IT TO STOP.
 *
 * 29 September, measured on `tool_call_log`: four calls to
 * `respond_to_introduction` from two REAL accounts (no test seats), and the
 * ids passed were `request_id=1`, `0`, `1`, `1`. Those are ordinal positions —
 * „the first request" — not ids; a real one is a number like 1981. Neither
 * account had a pending request at all: each has exactly one in its whole
 * history and both were answered weeks earlier (595 on 31 July, 531 on
 * 8 September).
 *
 * SO THE REFUSAL WAS RIGHT, and this is not a bug in the lookup. What it did
 * not do is say what to do instead: `why.sh` recorded ->ok 0 across all four,
 * with one run answering the refusal by inventing a SECOND id. A guard that
 * only says „no" leaves the next actor guessing, which is the same shape as
 * the three faults fixed above — a message that does not carry enough for the
 * reader to act correctly.
 *
 * It is written for the model, because the model is who reads a tool error.
 */
const ERR_NOT_FOUND =
  'მოთხოვნა ვერ მოიძებნა. ნუ გამოიცნობ id-ს და ნუ სცდი სხვა რიცხვს — ' +
  'request_id არის კონკრეტული ნომერი შენი შემოსული მოთხოვნებიდან (მაგ. 1981), ' +
  'და არა რიგითობა სიაში (0, 1, 2). თუ ხელთ არ გაქვს, ჯერ გადაამოწმე შემოსული ' +
  'მოთხოვნები; თუ იქ არაფერია, უთხარი მომხმარებელს, რომ პასუხის მოლოდინში ' +
  'მოთხოვნა არ არის.';
const ERR_ALREADY_ANSWERED = 'ამ მოთხოვნაზე უკვე გაქვს პასუხი';

export interface RequestRow {
  id: number;
  request_ref: string;
  requester_user_id: number;
  mediator_user_id: number | null;
  target_name: string;
  target_user_id: number | null;
  target_phone: string | null;
  message: string | null;
  status: string;
  /** Row 210: the requester's goal this was raised for, when there was one. */
  requester_task_id: number | null;
  /** Row 210 reopened: the chat it was asked in, when there was no goal. */
  origin_thread_id: number | null;
  /** #1750: where the go-between was asked, and when — their own lines since. */
  mediator_thread_id: number | null;
  created_at: Date | string | null;
}

async function loadRequestForMediator(
  mediatorUserId: string,
  target: { requestId?: number; requestRef?: string },
): Promise<RequestRow | null> {
  const byRef = target.requestRef !== undefined;
  // AN ID THAT IS NOT AN ID IS „NOT FOUND", NOT A CRASH. `respond_to_introduction`
  // hands `input['request_id']` over as a CAST, not a conversion — a missing
  // field arrives as `undefined` (harmless, it becomes NULL and matches
  // nothing) but a word arrives as a word, and `ir.id = 'abc'` makes Postgres
  // raise `invalid input syntax for type integer`. Nothing catches a tool that
  // throws, so that ends the mediator's whole run instead of telling them the
  // request was not found — which is what this function already says.
  const id = target.requestId;
  if (!byRef && !(Number.isInteger(id) && (id as number) > 0)) return null;
  const result = await query<RequestRow>(
    `SELECT ir.id, ir.request_ref, ir.requester_user_id, ir.mediator_user_id,
            ir.target_name, ir.target_user_id, ir.target_phone, ir.message, ir.status,
            ir.requester_task_id, ir.origin_thread_id, ir.mediator_thread_id, ir.created_at
     FROM introduction_requests ir
     WHERE ${RESPONDER_COND(1)} AND ${byRef ? 'ir.request_ref = $2' : 'ir.id = $2'}
     LIMIT 1`,
    [mediatorUserId, byRef ? target.requestRef : target.requestId],
  );
  return result.rows[0] ?? null;
}

/**
 * PLATE v301 G6, THE SECOND HALF: the mediator was offered „connect them
 * directly" for somebody whose number is not in his phone, chose it, and the
 * asker was then told „the contact has not come through". „Directly" is only
 * a real choice when there is a number to hand over.
 *
 * The same reading the accept itself makes: a number on the request, the
 * target's own account, or EXACTLY ONE match in the mediator's book. Null when
 * the request is not his to answer — the ordinary path then says so.
 */
export async function mediatorCanHandOver(
  mediatorUserId: string,
  requestId: number,
): Promise<boolean | null> {
  const req = await loadRequestForMediator(mediatorUserId, { requestId });
  if (req === null) return null;
  if (req.target_phone) return true;
  if (req.target_user_id !== null) {
    const own = await query<{ phone: string }>(
      'SELECT phone FROM "UserPhone" WHERE "userId" = $1 LIMIT 1',
      [req.target_user_id],
    );
    if (own.rows.length > 0) return true;
  }
  const matches = await findContactPhonesByName(mediatorUserId, req.target_name, 2);
  return matches.length === 1;
}

// The outcome as a MESSAGE in the requester's thread. A push notification
// fires once, on one device, and is gone; the thread is what persists, and it
// used to keep reading "ველოდები პასუხს" forever after a decline — the asker
// concluded the person ignored him when she had answered clearly (ticket 4
// PART B miss 3).
/**
 * What the REQUESTER is told when the mediator answers, in their own language.
 *
 * Was Georgian on every account until 20 September — found by reading ahead
 * while the seat was mid-test, after the same read caught three Georgian
 * buttons in the channel refusal. The target's side had been localised that
 * morning; this side and the mediator's had not.
 */
export async function outcomeMessage(
  req: RequestRow,
  action: IntroductionAction,
  _response?: string,
): Promise<string> {
  const language = await userLanguage(String(req.requester_user_id)).catch(
    () => 'ka' as RunLanguage,
  );
  // #1750 / D648 (later than row 254, which kept the answer quoted): nobody's
  // words are quoted to another person, a yes included. The answer's meaning
  // goes to the goal's run (wakeRequestersGoal), which says it in its own words.
  return introOutcomeLine(
    language,
    req.target_name,
    action === 'accept',
    req.mediator_user_id === null,
    action === 'accept' ? null : await answeringMediatorName(req).catch(() => null),
  );
}

export interface AcceptOutcome {
  /** Extra lines appended to the requester's outcome message. */
  requesterExtra: string;
  /** Closing line for the mediator's own thread — what happens next. */
  mediatorFollowUp: string;
  /**
   * What became of the number. The requester's GOAL wake needs this, and
   * before request 1123 it was not given it — so the model guessed, and told
   * the asker the opposite of what the target had just been told. One fact,
   * one branch, three accounts that agree.
   *
   * ⚠️ THREE STATES, NOT TWO — row 309. It was a boolean until 29 September,
   * and „no number moved" collapsed a person's decision together with our own
   * lookup failing. See `IntroContactOutcome`.
   */
  contactOutcome: IntroContactOutcome;
  /** #6771: requesterExtra is the whole message, not a tail to the outcome line. */
  readonly replacesOutcomeLine?: boolean;
}

/** The requester's message on this answer: the outcome line and its tail, or the tail alone when it is whole. */
export async function requesterOutcomeText(
  req: RequestRow,
  action: IntroductionAction,
  response: string | undefined,
  outcome: AcceptOutcome | undefined,
): Promise<string> {
  if (outcome?.replacesOutcomeLine === true) return outcome.requesterExtra;
  return (await outcomeMessage(req, action, response)) + (outcome?.requesterExtra ?? '');
}

/**
 * Task 16 — Accept must PRODUCE something. 13 introductions were accepted on
 * this system and not one gave the requester a way to talk to the target or
 * told the target anything. On a mediated accept:
 *   1. the requester's thread gets the target's contact (the one the mediator
 *      holds — accepting the introduction IS consenting to connect the two;
 *      same consent shape as the share_contact path);
 *   2. a registered target gets their own thread + push saying who is coming
 *      and on whose word — never the requester's number, only their name;
 *   3. the mediator's thread says what was done in their name.
 * Degrades honestly when the target cannot be resolved: the requester is told
 * to get the contact from the mediator directly.
 */
export async function deliverAcceptOutcome(
  req: RequestRow,
  mediatorName: string,
  channel: IntroChannel,
): Promise<AcceptOutcome> {
  /**
   * ⚠️ THE NUMBER IS READ FROM THE ROW, AND NOTHING LOOKS IT UP A SECOND TIME —
   * 29 September, and one stale read was three Pr1 faults at once.
   *
   * A second lookup used to stand here, `LOWER(alias) = LOWER(target_name)`,
   * because `req` kept arriving without a number. It arrived without one
   * because it is read BEFORE the accept's own UPDATE — not because none had
   * been found. `findContactPhonesByName` (both alphabets, spelling variants,
   * the mediator's tags) had already resolved the contact and stored it a few
   * lines earlier. This function then threw that away and re-derived the same
   * answer with the weakest rule in the file, which could not match a name
   * saved in Latin letters against a request written in Georgian.
   *
   * MEASURED ON THE FOUNDER'S OWN, request 1981: `intro_channel = 'direct'`
   * and `target_phone` SET — and he was told „კონტაქტი ვერ ვიპოვე შენს
   * წიგნაკში" (308); the requester was told he had chosen to stay in the
   * middle, the opposite of what he chose (309); and the target, who IS a
   * Netai member, was never linked, so nobody ever asked him (316). Across
   * every accepted direct introduction: 14, of which 9 carry a number, 8 of
   * those were never linked to a member, and all 8 of those numbers belong to
   * Netai members who were never told.
   *
   * THE FIX IS NOT A BETTER LADDER HERE. It is that the caller now hands over
   * the row the UPDATE returned, so the one lookup that ran is the one that
   * counts. Two rules for one question is what produced a false sentence about
   * a real person's decision.
   */
  const targetPhone = req.target_phone;

  // A registered target learns what happens next (their own thread + push).
  let targetUserId = req.target_user_id;
  if (targetUserId === null && targetPhone) {
    const member = await query<{ userId: number }>(
      `SELECT "userId" FROM "UserPhone"
       WHERE regexp_replace(phone, '\\D', '', 'g') = regexp_replace($1, '\\D', '', 'g')
       LIMIT 1`,
      [targetPhone],
    );
    targetUserId = member.rows[0]?.userId ?? null;
  }
  // Lika's manual test (6 Nov): the target had an old account and had never used Netai,
  // and was „asked first" twice — the owner would have waited for ever. Only a target
  // who uses Netai is asked; anyone else gets the off-Netai handover.
  if (targetUserId !== null && !(await targetUsesNetai(targetUserId))) targetUserId = null;

  const requesterName = await query<{ name: string | null }>(
    'SELECT name FROM "User" WHERE id = $1 LIMIT 1',
    [req.requester_user_id],
  );
  const requester = requesterName.rows[0]?.name?.trim() || 'Netai-ს მომხმარებელი';

  // #8945: a member target is asked first; the number moves only on their yes.
  const asksTheTargetFirst =
    targetUserId !== null &&
    String(targetUserId) !== String(req.requester_user_id) &&
    channel === 'direct' &&
    targetPhone !== null;
  if (asksTheTargetFirst && targetUserId !== null) {
    const asked = await askTheTargetFirst(req, targetUserId, requester, mediatorName);
    if (asked) return awaitingTheTarget(req, requester, mediatorName);
  }
  if (targetUserId !== null && String(targetUserId) !== String(req.requester_user_id)) {
    try {
      // The TARGET's own language. This is the message that tells somebody
      // their phone number has left another person's phonebook, so of the
      // three the introduction writes it is the one that can least afford to
      // arrive in a script they cannot read.
      const language = await userLanguage(String(targetUserId)).catch(() => 'ka' as RunLanguage);
      // #6767: the target reads both names as he saved them.
      const [asker, between] = await Promise.all([
        nameAsReaderSaved(targetUserId, req.requester_user_id, requester),
        req.mediator_user_id === null
          ? mediatorName
          : nameAsReaderSaved(targetUserId, req.mediator_user_id, mediatorName),
      ]);
      await learnGeorgianSpellings([asker, between]);
      const thread = await createThread(
        String(targetUserId),
        'regular',
        introAcceptedTitle(language, asker),
      );
      // Row 254, second cut: „their reason: „…"" — the frame is this reader's
      // and the reason is the requester's own sentence. Same shape as the ask.
      const why = req.message?.trim() ? scrubText(req.message.trim()) : null;
      const relayed = why === null ? null : await relayedForReader(why, language, 'request');
      await saveThreadMessage(
        thread.id,
        targetUserId,
        'assistant',
        introAcceptedOpening(
          language,
          between,
          asker,
          relayed?.text ?? why,
          channel === 'direct' && targetPhone !== null,
        ),
      );
      await sendPushNotification(String(targetUserId), {
        ...introAcceptedPush(language, between, asker),
        url: `/chat/${thread.id}`,
      }).catch(() => undefined);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `[intro] target-side outcome failed for request ${req.id}:`,
        (err as Error).message,
      );
    }
  }

  /**
   * THE MEDIATOR'S CHOICE, and it is the whole of item 5.
   *
   * „ჩემი გავლით" means the contact is not handed over. The requester is told
   * the introduction stands and that the way to reach the target is through
   * the person who agreed to it — which is the arrangement they chose, not a
   * failure to find a number.
   *
   * It is kept apart from the „no number found" case below on purpose: those
   * two produce the same silence and mean opposite things. One is somebody
   * deciding to stay in the middle; the other is us not knowing a number. A
   * reader who cannot tell them apart will chase the mediator for a contact
   * they deliberately withheld.
   */
  // Each side reads its own; the requester and the mediator need not share a
  // language, and the requester's line is the one that carries a phone number.
  const requesterLanguage = await userLanguage(String(req.requester_user_id)).catch(
    () => 'ka' as RunLanguage,
  );
  const mediatorLanguage =
    req.mediator_user_id === null
      ? requesterLanguage
      : await userLanguage(String(req.mediator_user_id)).catch(() => 'ka' as RunLanguage);

  if (channel === 'via_mediator') {
    return {
      requesterExtra: introRequesterExtra(
        requesterLanguage,
        mediatorName,
        req.target_name,
        null,
        true,
        false,
      ),
      mediatorFollowUp: introMediatorFollowUp(
        mediatorLanguage,
        requester,
        req.target_name,
        null,
        true,
        false,
      ),
      // A decision, not a failure: this is the `via_mediator` branch, where
      // the mediator chose to stay in the middle.
      contactOutcome: 'kept_by_mediator',
    };
  }

  const targetWasTold = targetUserId !== null;
  if (!targetWasTold) await learnGeorgianSpellings([mediatorName, req.target_name]);
  // Tester's report 8 Nov, C5: what the go-between typed is the contact they gave
  // now, so it wins over a number found in anybody's phonebook.
  if (!targetWasTold) {
    const typed = typedContactIn(await goBetweensLinesSinceAsked(req));
    if (typed !== null) {
      return {
        replacesOutcomeLine: true,
        requesterExtra: typedContactLine(requesterLanguage, mediatorName, req.target_name, typed),
        mediatorFollowUp: typedContactMediatorLine(mediatorLanguage, requester, req.target_name),
        contactOutcome: 'handed_over_off_netai',
      };
    }
  }
  const offNetai =
    targetWasTold || targetPhone === null
      ? null
      : introAcceptedOffNetai(requesterLanguage, mediatorName, req.target_name, targetPhone);
  return {
    ...(offNetai !== null && { replacesOutcomeLine: true }),
    requesterExtra:
      offNetai ??
      introRequesterExtra(
        requesterLanguage,
        mediatorName,
        req.target_name,
        targetPhone,
        false,
        targetWasTold,
      ),
    mediatorFollowUp: introMediatorFollowUp(
      mediatorLanguage,
      requester,
      req.target_name,
      targetPhone,
      false,
      targetWasTold,
    ),
    /**
     * The same branch the other two messages came from — `targetPhone` is what
     * actually decides whether anything moved.
     *
     * ⚠️ AND THE EMPTY CASE IS `not_found`, NOT `kept_by_mediator`. This is the
     * `direct` branch: the mediator asked for the two to be connected. If there
     * is no number here, that is our lookup coming back empty, and saying they
     * „chose to keep the connection" reports our failure as their decision —
     * row 309, and it happened to the founder on his own account.
     */
    // Misho's yes, 2 Nov: a number handed to someone never on Netai is not a Netai channel.
    contactOutcome:
      targetPhone === null ? 'not_found' : targetWasTold ? 'handed_over' : 'handed_over_off_netai',
  };
}

/**
 * #8945 (battery 5 Nov, case 6 ×3): the target's own thread, with the question
 * and its two buttons, recorded on the request. False when it could not be
 * written: the old handover then stands, as it did before.
 */
async function askTheTargetFirst(
  req: RequestRow,
  targetUserId: number,
  requester: string,
  mediatorName: string,
): Promise<boolean> {
  try {
    const language = await userLanguage(String(targetUserId)).catch(() => 'ka' as RunLanguage);
    const [asker, between] = await Promise.all([
      nameAsReaderSaved(targetUserId, req.requester_user_id, requester),
      req.mediator_user_id === null
        ? mediatorName
        : nameAsReaderSaved(targetUserId, req.mediator_user_id, mediatorName),
    ]);
    await learnGeorgianSpellings([asker, between]);
    const why = req.message?.trim() ? scrubText(req.message.trim()) : null;
    const relayed = why === null ? null : await relayedForReader(why, language, 'request');
    const thread = await createThread(
      String(targetUserId),
      'regular',
      introAcceptedTitle(language, asker),
    );
    await saveThreadMessage(
      thread.id,
      targetUserId,
      'assistant',
      targetQuestion(language, between, asker, relayed?.text ?? why),
      'message',
      null,
      targetChoices(language),
    );
    await query(
      `UPDATE introduction_requests SET target_thread_id = $2, target_asked_at = NOW() WHERE id = $1`,
      [req.id, thread.id],
    );
    await sendPushNotification(String(targetUserId), {
      ...introAcceptedPush(language, between, asker),
      url: `/chat/${thread.id}`,
    }).catch(() => undefined);
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[intro] request ${req.id}: the target could not be asked first:`,
      (err as Error).message,
    );
    return false;
  }
}

/** What the asker and the go-between read while the target's answer is awaited. */
async function awaitingTheTarget(
  req: RequestRow,
  requester: string,
  mediatorName: string,
): Promise<AcceptOutcome> {
  const requesterLanguage = await userLanguage(String(req.requester_user_id)).catch(
    () => 'ka' as RunLanguage,
  );
  const mediatorLanguage =
    req.mediator_user_id === null
      ? requesterLanguage
      : await userLanguage(String(req.mediator_user_id)).catch(() => 'ka' as RunLanguage);
  return {
    requesterExtra: askerWaitsLine(requesterLanguage, mediatorName, req.target_name),
    mediatorFollowUp: mediatorAskedLine(mediatorLanguage, requester, req.target_name),
    contactOutcome: 'awaiting_target',
  };
}

const REQUEST_ROW_COLUMNS = `ir.id, ir.request_ref, ir.requester_user_id, ir.mediator_user_id,
            ir.target_name, ir.target_user_id, ir.target_phone, ir.message, ir.status,
            ir.requester_task_id, ir.origin_thread_id, ir.mediator_thread_id, ir.created_at`;

const TARGET_QUESTION_QUERY_TIMEOUT_MS = 3_000;
const PASSED_ON_QUERY_TIMEOUT_MS = 3_000;

/**
 * Lika's manual test (6 Nov): Tornike wrote „მე ვერ ვიზამ, მაგრამ გიორგი
 * დაგაკავშირებს"; his assistant passed the request on to Giorgi (5347) and then
 * also recorded a yes, and Lika read „Tornike agreed". Passing it on is this
 * go-between's answer: they will not introduce themselves. The name of the
 * person it went to, when this go-between passed this request on; else null.
 */
export async function requestPassedOnTo(
  mediatorUserId: string,
  requestId: number,
): Promise<string | null> {
  try {
    const passed = await query<{ name: string | null }>(
      `SELECT NULLIF(TRIM(m.name), '') AS name
         FROM introduction_requests o
         JOIN introduction_requests f
           ON f.forwarded_by_user_id = $1::int
          AND f.requester_user_id = o.requester_user_id
          AND LOWER(TRIM(f.target_name)) = LOWER(TRIM(o.target_name))
          AND f.created_at >= o.created_at
         LEFT JOIN "User" m ON m.id = f.mediator_user_id
        WHERE o.id = $2
        ORDER BY f.created_at DESC
        LIMIT 1`,
      [mediatorUserId, requestId],
      PASSED_ON_QUERY_TIMEOUT_MS,
    );
    const row = passed.rows[0];
    return row === undefined ? null : (row.name ?? '');
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      '[intro] could not read whether the request was passed on:',
      (err as Error).message,
    );
    return null;
  }
}

/** The go-between's answer when they passed the request on: not a yes of their own. */
export function passedOnAnswer(passedTo: string): string {
  return passedTo === ''
    ? 'თვითონ ვერ დაგაკავშირებ — თხოვნა სხვას გადავეცი, ვინც შეძლებს.'
    : `თვითონ ვერ დაგაკავშირებ — თხოვნა ${geoName(georgianScriptName(passedTo), 'dat')} გადავეცი.`;
}

/** The target typed, answered or searched in Netai; true when that cannot be read (as before). */
export async function targetUsesNetai(targetUserId: number): Promise<boolean> {
  try {
    const used = await query<{ id: number }>(
      `SELECT u.id FROM "User" u WHERE u.id = $1 AND ${netaiMember('u')} LIMIT 1`,
      [targetUserId],
      TARGET_QUESTION_QUERY_TIMEOUT_MS,
    );
    return used.rows.length > 0;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[intro] could not read whether the target uses Netai:', (err as Error).message);
    return true;
  }
}

/** A target question on this thread still waits for its answer (#8945). */
async function targetQuestionIsOpen(threadId: number, targetUserId: string): Promise<boolean> {
  const open = await query<{ id: number }>(
    `SELECT ir.id FROM introduction_requests ir
      WHERE ir.target_thread_id = $1 AND ir.target_answered_at IS NULL AND ir.status = 'accepted'
        AND ir.target_asked_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM threads t WHERE t.id = $1 AND t.user_id = $2::int)
      LIMIT 1`,
    [threadId, targetUserId],
    TARGET_QUESTION_QUERY_TIMEOUT_MS,
  );
  return open.rows.length > 0;
}

/**
 * The target's answer: a button or a plain yes at once; any other line, while the
 * question is open, read by its meaning (the tester's battery, 6 Nov, C4).
 */
async function targetAnswerIn(
  targetUserId: string,
  threadId: number,
  line: string,
): Promise<TargetAnswer | null> {
  const plain = targetAnswerOf(line);
  if (plain !== null) return plain;
  if (!(await targetQuestionIsOpen(threadId, targetUserId))) return null;
  return readTargetAnswer(line, { userId: targetUserId, threadId });
}

/**
 * #8945: the target's answer to the question put on their own thread. Null when
 * this line is no answer, or no question waits on this thread for this person.
 * Closed once: a second tap finds nothing open.
 */
export async function settleTargetAnswer(
  targetUserId: string,
  threadId: number,
  line: string,
): Promise<string | null> {
  const answer = await targetAnswerIn(targetUserId, threadId, line);
  if (answer === null) return null;
  const closed = await query<RequestRow>(
    `UPDATE introduction_requests ir
        SET target_answered_at = NOW(), target_said_yes = $3
      WHERE ir.target_thread_id = $1 AND ir.target_answered_at IS NULL AND ir.status = 'accepted'
        AND EXISTS (SELECT 1 FROM threads t WHERE t.id = $1 AND t.user_id = $2::int)
      RETURNING ${REQUEST_ROW_COLUMNS}`,
    [threadId, targetUserId, answer === TargetAnswer.Yes],
  );
  const req = closed.rows[0];
  if (req === undefined) return null;
  await tellWhatTheTargetSaid(req, answer, Number(targetUserId));
  const language = await userLanguage(targetUserId).catch(() => 'ka' as RunLanguage);
  const named = await query<{ name: string | null }>(
    'SELECT name FROM "User" WHERE id = $1 LIMIT 1',
    [req.requester_user_id],
  );
  const requester = named.rows[0]?.name?.trim() || '';
  const asker = await nameAsReaderSaved(Number(targetUserId), req.requester_user_id, requester);
  return targetSettledLine(language, answer, asker);
}

/** How far back a question to the person reached still waits for their answer. */
const WAITING_QUESTION_DAYS = 7;
/** A number is the same number whatever its country code: its last nine digits. */
const WAITING_NUMBER_DIGITS = 9;
/** The plain yes a waiting question is answered with (plainYes.ts). */
const PLAIN_YES = 'კი';

/**
 * Lika's podcast test (12 Nov, B02/B04): the person a request was meant to
 * reach had the server's question waiting — „do you want to meet him?" — and
 * wrote „connect me with him directly". The run opened a NEW request instead,
 * so the asker was asked whether he wanted to meet the very person he had asked
 * for, as a go-between, in a third conversation. Asking to meet somebody whose
 * own request to meet you is waiting on your answer IS your yes to it: it is
 * answered, and the two are connected the way that yes always connects them.
 * Returns what to tell the owner, or null when no such question waits.
 */
export async function yesToTheirWaitingRequest(
  targetUserId: string,
  phones: readonly unknown[],
): Promise<string | null> {
  const keys = phones
    .filter((p): p is string => typeof p === 'string')
    .map((p) => p.replace(/\D/g, ''))
    .filter((d) => d.length >= WAITING_NUMBER_DIGITS)
    .map((d) => d.slice(-WAITING_NUMBER_DIGITS));
  if (keys.length === 0) return null;
  try {
    const waiting = await query<{ thread_id: number }>(
      `SELECT ir.target_thread_id AS thread_id
         FROM introduction_requests ir
         JOIN threads t ON t.id = ir.target_thread_id AND t.user_id = $1::int
         JOIN "UserPhone" up ON up."userId" = ir.requester_user_id
        WHERE ir.status = 'accepted' AND ir.target_answered_at IS NULL
          AND ir.target_asked_at > NOW() - make_interval(days => $3)
          AND right(regexp_replace(up.phone, '\\D', '', 'g'), $4) = ANY($2::text[])
        ORDER BY ir.target_asked_at DESC
        LIMIT 1`,
      [targetUserId, keys, WAITING_QUESTION_DAYS, WAITING_NUMBER_DIGITS],
      TARGET_QUESTION_QUERY_TIMEOUT_MS,
    );
    const threadId = waiting.rows[0]?.thread_id;
    if (threadId === undefined) return null;
    return await settleTargetAnswer(targetUserId, threadId, PLAIN_YES);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      '[intro] could not read a waiting request to this member:',
      (err as Error).message,
    );
    return null;
  }
}

/** The go-between's line: the target's answer, and that the two now share a chat (#8878). */
async function mediatorHearsTheTarget(
  req: RequestRow,
  mediatorUserId: number,
  answer: TargetAnswer,
  chatOpened: boolean,
): Promise<string> {
  const language = await userLanguage(String(mediatorUserId)).catch(() => 'ka' as RunLanguage);
  const answered = targetAnsweredLine(language, answer, req.target_name);
  if (!chatOpened) return answered;
  const named = await query<{ name: string | null }>(
    'SELECT name FROM "User" WHERE id = $1 LIMIT 1',
    [req.requester_user_id],
  );
  const asker = await nameAsReaderSaved(
    mediatorUserId,
    req.requester_user_id,
    named.rows[0]?.name?.trim() || '',
  );
  return `${answered} ${introducerToldLine(language, asker, req.target_name)}`;
}

/** The asker (with the number, on a yes) and the go-between hear the target's answer. */
async function tellWhatTheTargetSaid(
  req: RequestRow,
  answer: TargetAnswer,
  targetUserId: number,
): Promise<void> {
  const yes = answer === TargetAnswer.Yes;
  // #8878: the double yes opens the two members' own chat.
  const chatOpened =
    yes &&
    (await openMeetingChat({
      requestId: req.id,
      askerUserId: req.requester_user_id,
      targetUserId,
      mediatorUserId: req.mediator_user_id,
      need: req.message?.trim() ? scrubText(req.message.trim()) : null,
    }));
  const mediatorName = (await answeringMediatorName(req).catch(() => null)) ?? '';
  const requesterLanguage = await userLanguage(String(req.requester_user_id)).catch(
    () => 'ka' as RunLanguage,
  );
  const toRequester =
    targetAnsweredLine(requesterLanguage, answer, req.target_name) +
    (yes
      ? introRequesterExtra(
          requesterLanguage,
          mediatorName,
          req.target_name,
          req.target_phone,
          false,
          true,
        )
      : '');
  const threads = await getThreadsByIntroRequestId(req.id).catch(() => []);
  for (const thread of threads) {
    const own = isMediatorSide(thread)
      ? await mediatorHearsTheTarget(req, thread.user_id, answer, chatOpened)
      : isRequesterSide(thread)
        ? toRequester
        : null;
    if (own !== null)
      await saveThreadMessage(thread.id, thread.user_id, 'assistant', own).catch(() => undefined);
  }
  if (yes) {
    await notifyRequester(req, true, toRequester);
    await wakeRequestersGoal(req, true, 'handed_over', true, undefined);
  } else if (req.requester_task_id !== null) {
    const { startIntroOutcome } = await import('./taskEngine.service');
    startIntroOutcome(req.requester_task_id, targetDeclinedEvent(req.target_name));
  }
}

/**
 * Reflect the request's outcome on BOTH of its threads so every device shows
 * the same state: the mediator's incoming thread is settled (or snoozed), the
 * requester's outgoing thread gets the outcome WRITTEN INTO IT and flips to
 * "answer arrived". Best-effort.
 */
async function syncRequestThreads(
  req: RequestRow,
  action: IntroductionAction,
  response?: string,
  outcome?: AcceptOutcome,
  /** #8912: the answer was given in chat, and the run says what was done itself. */
  theRunSaysIt = false,
): Promise<boolean> {
  // #1651: whether the outcome line went into a thread the requester's goal
  // shares, so the goal's wake does not tell the owner the same thing again.
  let shownInGoalThread = false;
  try {
    const threads = await getThreadsByIntroRequestId(req.id);
    for (const thread of threads) {
      if (isMediatorSide(thread)) {
        await settleMediatorThread(req, thread, action, outcome, theRunSaysIt);
      } else if (isRequesterSide(thread) && action !== 'snooze') {
        await settleRequesterThread(req, thread, action, response, outcome);
        if (isSharedRequestThread(thread)) shownInGoalThread = true;
      }
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[intro] thread sync failed for request ${req.id}:`, (err as Error).message);
  }
  return shownInGoalThread;
}

/**
 * The status a mediator's thread is left in once the request in it is
 * answered or snoozed.
 *
 * ROW 305 (b): an ask thread the request only SHARED goes back to what the ask
 * says — `done` on it while its question is still open would file a question
 * somebody owes an answer to under „finished". Snoozing leaves it as it is for
 * the same reason; the snoozed request stops counting as waiting there by
 * itself (`A_REQUEST_WAITS_HERE`).
 *
 * The request's OWN thread is the request, and settles exactly as it always has.
 */
async function mediatorThreadStatusAfter(
  thread: RequestThread,
  action: IntroductionAction,
  ownerLanguage: RunLanguage,
): Promise<{ status: ThreadStatus; statusLine?: string | null }> {
  // The caption is the status's own default, in the owner's language.
  if (isSharedRequestThread(thread)) {
    return { status: await askThreadStatusAfterRequest(thread.id) };
  }
  if (action === 'snooze')
    return { status: 'waiting', statusLine: introSnoozedLine(ownerLanguage) };
  // D588 amended (Giorgi, G-129, 20 Oct 13:59Z): a go-between who has done her
  // part — said yes, handed the number over — has the case in „მოგვარებული",
  // for her only, still visible with its whole conversation. Her no too.
  return { status: 'done' };
}

/** What the go-between is told was done in their name. */
function mediatorCloseLine(action: IntroductionAction, outcome?: AcceptOutcome): string {
  return (
    outcome?.mediatorFollowUp ?? (action === 'accept' ? ACCEPT_CLOSE_LINE : DECLINE_CLOSE_LINE)
  );
}

async function settleMediatorThread(
  req: RequestRow,
  thread: RequestThread,
  action: IntroductionAction,
  outcome?: AcceptOutcome,
  theRunSaysIt = false,
): Promise<void> {
  const owner = String(thread.user_id);
  // Each side's own language — the two readers need not share one, and
  // this caption is on their screen as of 20 September.
  const ownerLanguage = await userLanguage(owner).catch(() => 'ka' as RunLanguage);
  // The responder sees what happened in their name (task 16) — on EVERY
  // resolve. #8912 (a real case, tester 82704; founder 19:07): when they
  // answered in chat, the run says it in its own words (ResolveOutcome.
  // whatWasDone) and no fixed line stands in for its reply. A button tap has
  // no run, so the line is written.
  if (action !== 'snooze' && !theRunSaysIt) {
    await saveThreadMessage(
      thread.id,
      thread.user_id,
      'assistant',
      mediatorCloseLine(action, outcome),
    ).catch(() => undefined);
  }
  const next = await mediatorThreadStatusAfter(thread, action, ownerLanguage);
  await setThreadStatus(owner, thread.id, next.status, {
    ...(next.statusLine !== undefined && { statusLine: next.statusLine }),
    requestRef: req.request_ref,
  });
}

const ACCEPT_CLOSE_LINE =
  'მადლობა! შენი თანხმობა გადაეცა — მან იცის, რომ დათანხმდი, და შესაძლოა მალე დაგიკავშირდეს.';
const DECLINE_CLOSE_LINE =
  'გასაგებია — უარი მშვიდად გადაეცა. შენი სახელით მეტი არაფერი გაკეთდება ამ თხოვნაზე.';

async function settleRequesterThread(
  req: RequestRow,
  thread: RequestThread,
  action: IntroductionAction,
  response?: string,
  outcome?: AcceptOutcome,
): Promise<void> {
  await saveThreadMessage(
    thread.id,
    thread.user_id,
    'assistant',
    await requesterOutcomeText(req, action, response, outcome),
  ).catch(() => undefined);
  /**
   * ROW 305 (b): a GOAL thread the request only shared keeps its own status.
   * It belongs to the goal, whose wake (row 210) is about to run on this very
   * answer and decide it; `done` here would put a running goal under
   * „finished" until then.
   */
  if (isSharedRequestThread(thread)) return;
  const ownerLanguage = await userLanguage(String(thread.user_id)).catch(() => 'ka' as RunLanguage);
  /**
   * B31's second half — „needs_you" was wrong twice over.
   *
   * Thread 21454, 22 September: the mediator ACCEPTED at 08:41, the
   * outcome was written correctly with the answer quoted, and the badge
   * over it read „Needs your answer". Nothing was needed from him, and
   * it was never his move — the whole thread is somebody else answering
   * a question he asked. The mediator's own incoming thread goes to
   * `done` on the same event, so one side of one fact was being closed
   * and the other left open.
   *
   * `done`, on a decline as well as an accept: the request is answered
   * either way and there is nothing left to do IN THIS THREAD. What
   * happens next belongs to his goal, which row 210's wake tells.
   *
   * The caption still says what happened. „Done" alone would lose the
   * one thing he wants to see from the list.
   */
  await setThreadStatus(String(thread.user_id), thread.id, 'done', {
    statusLine: introAnsweredLine(ownerLanguage),
    requestRef: req.request_ref,
  });
}

/**
 * Ticket 20 row 210 — the answer walks to the goal instead of waiting to be
 * asked about.
 *
 * The seat's run: Salome's introduction was agreed at 13:41:02 and her own
 * goal thread said nothing until she typed „anything new?" at 14:06:46.
 * Nothing had failed. Her push went, twice, and the request's own thread was
 * written to a second later — but the GOAL, the thread she was living in and
 * the thing that actually does the work, had no way of hearing, because until
 * today nothing tied a request to the goal it came out of.
 *
 * An ANSWERED ASK has woken its goal for weeks. An answered introduction is
 * the same event wearing a different table, and it had nothing to wake.
 *
 * Best-effort on purpose, and after the threads are synced: the answer itself
 * is recorded and visible whatever happens here, and an introduction must
 * never fail to be accepted because a wake could not be scheduled.
 */
/**
 * Row 210 reopened — the answer reaches the chat the person is watching even
 * when there is no goal to wake.
 *
 * `wakeRequestersGoal` needs a task, and 21 September showed what that leaves
 * out: a real person typed „სთხოვე ლიკას გამაცნოს ნიტა ჩხეიძე" into an
 * ordinary chat, the mediator agreed two minutes later, and her chat said
 * nothing — the outcome went to the request's own thread, which she was not
 * looking at. Request 1156, `requester_task_id` NULL.
 *
 * WRITTEN, NOT RUN, and that is the whole design. The outgoing-request thread
 * already receives this exact sentence from `syncRequestThreads`; the same
 * text goes into the origin chat. No model call, so it cannot cost tokens, hit
 * an empty wallet, or be phrased into something the other two messages do not
 * say. A goal-backed request is untouched — it is told by its wake, measured
 * today at 23 and 41 seconds, and a second copy would be noise.
 *
 * Best-effort, after the threads are synced, like every other delivery here:
 * an introduction must never fail to be accepted because a chat could not be
 * written to.
 */
async function tellTheChatItWasAskedIn(
  req: RequestRow,
  action: IntroductionAction,
  response: string | undefined,
  outcome: AcceptOutcome | undefined,
): Promise<void> {
  if (req.requester_task_id !== null) return;
  if (req.origin_thread_id === null || action === 'snooze') return;
  try {
    // Never twice into the same thread: when the request was raised inside its
    // own outgoing thread there is nothing to add.
    const ownThreads = await getThreadsByIntroRequestId(req.id);
    if (ownThreads.some((t) => t.id === req.origin_thread_id)) return;
    const text = await requesterOutcomeText(req, action, response, outcome);
    await saveThreadMessage(req.origin_thread_id, req.requester_user_id, 'assistant', text);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[intro] could not tell chat ${req.origin_thread_id} about request ${req.id}:`,
      (err as Error).message,
    );
  }
}

/** F2: the mediator's name on a mediated request; null when the target answered. */
async function answeringMediatorName(req: RequestRow): Promise<string | null> {
  if (req.mediator_user_id === null) return null;
  const result = await query<{ name: string | null }>(
    'SELECT name FROM "User" WHERE id = $1 LIMIT 1',
    [req.mediator_user_id],
  );
  return result.rows[0]?.name?.trim() || null;
}

/**
 * Tester's report 8 Nov, C6: the go-between's „here is my father's number: …"
 * reached the run as „[hidden]", while the number itself stood in the owner's
 * chat. The run decided it had invented the number and told the owner a correct
 * number was „wrong and made up". When the server has handed the contact over,
 * the hidden number says so.
 */
export const NUMBER_ALREADY_SENT = '[ნომერი — სერვერმა მფლობელს უკვე გაუგზავნა, ის სწორია]';

export function answerForTheRun(answer: string, outcome: IntroContactOutcome): string {
  const scrubbed = scrubText(answer);
  const sent = outcome === 'handed_over' || outcome === 'handed_over_off_netai';
  return sent ? scrubbed.split(REDACTED).join(NUMBER_ALREADY_SENT) : scrubbed;
}

async function wakeRequestersGoal(
  req: RequestRow,
  accepted: boolean,
  contactOutcome: IntroContactOutcome,
  shownInGoalThread: boolean,
  response: string | undefined,
  targetOffNetai = false,
): Promise<void> {
  if (req.requester_task_id === null) {
    // Not awaited: it is a whole run of the asker's own, and the answerer's run is waiting.
    void tellTheAnswerWhereItWasAsked(req, accepted, response);
    return;
  }
  try {
    const mediatorName = await answeringMediatorName(req);
    const ownLines = await goBetweensLinesSinceAsked(req);
    const answer = ownLines ?? response?.trim() ?? '';
    const [{ startIntroOutcome }, { introOutcomeEvent }] = await Promise.all([
      import('./taskEngine.service'),
      import('./taskEngine.events'),
    ]);
    startIntroOutcome(
      req.requester_task_id,
      introOutcomeEvent(
        req.target_name,
        accepted,
        contactOutcome,
        mediatorName,
        shownInGoalThread,
        {
          answer: answer === '' ? null : answerForTheRun(answer, contactOutcome),
          // K9 audit B6: a mediator the approved plan asks — acting on their suggestion is the plan's.
          mediatorInPlan:
            req.mediator_user_id !== null &&
            (await approvedPlanNamesMember(req.requester_task_id, req.mediator_user_id)),
        },
        targetOffNetai,
      ),
    );
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[intro] could not wake goal ${req.requester_task_id} for request ${req.id}:`,
      (err as Error).message,
    );
  }
}

/**
 * Lika's podcast test (12 Nov, E13): a request with no goal behind it — sent
 * from another conversation — still tells its asker what the person wrote,
 * in that conversation (introAnswerInChat.ts). Best-effort: the answer stands.
 */
async function tellTheAnswerWhereItWasAsked(
  req: RequestRow,
  accepted: boolean,
  response: string | undefined,
): Promise<void> {
  try {
    const answer = (await goBetweensLinesSinceAsked(req)) ?? response?.trim() ?? '';
    const answeredBy = (await answeringMediatorName(req)) ?? req.target_name;
    const { tellTheAnswerInTheChat } = await import('./introAnswerInChat');
    await tellTheAnswerInTheChat({
      requesterUserId: String(req.requester_user_id),
      originThreadId: req.origin_thread_id,
      answeredBy,
      accepted,
      answer,
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[intro] could not tell the answer to request ${req.id} where it was asked:`,
      (err as Error).message,
    );
  }
}

/**
 * The requester hears the answer: the lock screen gets the notice, and
 * WhatsApp gets `answer` itself — the message just written in their
 * conversation (Misho, 30 Nov: „პასუხი ყოველთვის იქ გააგზავნე საიდანაც
 * გწერენ"; his own request's „answer came, open Netai" with a link was the case).
 */
async function notifyRequester(req: RequestRow, accepted: boolean, answer: string): Promise<void> {
  // The requester's own language — a lock screen is all they see, and there is
  // no thread around it to make a foreign sentence guessable.
  const language = await userLanguage(String(req.requester_user_id)).catch(
    () => 'ka' as RunLanguage,
  );
  const url = await requesterConversationUrl(req.id, req.requester_user_id).catch(() => '/chat');
  await sendPushNotification(
    String(req.requester_user_id),
    { ...introAnsweredPush(language, req.target_name, accepted), url },
    // An answered introduction is worth a WhatsApp template.
    { highValue: true, whatsappText: chatTextForWhatsapp(answer) },
  ).catch((err: unknown) =>
    // eslint-disable-next-line no-console
    console.error(`[intro] requester of ${req.id} not notified:`, (err as Error).message),
  );
}

/** The requester's message on this answer, or '' when it cannot be written (the notice then stands). */
async function requesterAnswerText(
  req: RequestRow,
  action: IntroductionAction,
  response: string | undefined,
  outcome: AcceptOutcome | undefined,
): Promise<string> {
  try {
    return await requesterOutcomeText(req, action, response, outcome);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[intro] answer text for ${req.id} not built:`, (err as Error).message);
    return '';
  }
}

/**
 * The ONE place an introduction request gets answered or snoozed — the chat
 * tool (respond_to_introduction) and the REST buttons both land here, so
 * status guards, requester push, thread sync and analytics behave identically
 * regardless of where the decision was made. Idempotent: repeating an already-
 * applied answer succeeds; a CONFLICTING answer is refused.
 */
/**
 * ⚠️ AN ANSWERED REQUEST KEPT ITS BUTTONS — the tester, seat Test 4,
 * 25 September.
 *
 * Two introduction cards from 23 September, both already answered — their own
 * text says „I have given … contact" — still showing Connect / Keep it /
 * Decline / Remind me later. Pressing „Remind me later" answered 409
 * „ამ მოთხოვნაზე უკვე გაქვს პასუხი". The founder's standing rule is that after
 * an answer, zero buttons remain.
 *
 * `GET /requests` was never the problem: it filters `status = 'pending'` and
 * always did. The card comes from a `pending_updates` row of kind
 * `intro_request`, and NOTHING retired that row when the request was answered.
 * Every other kind here has that path — the comment on the release query says
 * it out loud about a goal's question: „both paths delete the held row" —
 * and this kind was simply never given one.
 *
 * AND IT WAS NOT ONLY BUTTONS. A held row is counted by `countHeldUpdates`,
 * which is the „კიდევ 6 განახლება გელოდება" line a real person read on her own
 * phone this morning and could not make sense of. An answered request was
 * padding that number.
 *
 * Best-effort by deliberate choice: an introduction that was accepted must not
 * fail because a card could not be tidied away. The stale card is the smaller
 * harm, and the read-side guard in `pendingUpdates.service` catches whatever
 * this misses — including the rows already stranded, which this can never
 * reach.
 */
async function dropIntroCard(mediatorUserId: string, requestId: number): Promise<void> {
  try {
    await query(
      `DELETE FROM pending_updates
        WHERE user_id = $1 AND kind = 'intro_request'
          AND payload->>'request_id' = $2::text`,
      [mediatorUserId, String(requestId)],
    );
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error(`[intro] request ${requestId}: could not retire its card:`, error);
  }
}

/**
 * #1783 (tester 41317, conv 40658): her „yes, but only Saturday morning" was
 * taken as an answer to the earlier question in the same thread; the send was
 * refused and the reply still said „პასუხი გაიგზავნა.". The open request this
 * thread was asked about, when there is one.
 */
export async function pendingIntroInMediatorThread(
  mediatorUserId: string,
  threadId: number,
): Promise<number | null> {
  const result = await query<{ id: number }>(
    `SELECT id FROM introduction_requests
      WHERE mediator_thread_id = $1 AND mediator_user_id = $2 AND status = 'pending'
      ORDER BY id DESC
      LIMIT 1`,
    [threadId, mediatorUserId],
    PENDING_INTRO_QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.id ?? null;
}

/**
 * #8949: the newest introduction request asked in this conversation, whatever its
 * state — an answer given here belongs to it, never to a request in another chat.
 */
export async function requestAskedInThread(
  mediatorUserId: string,
  threadId: number,
): Promise<number | null> {
  const result = await query<{ id: number }>(
    `SELECT id FROM introduction_requests
      WHERE mediator_thread_id = $1 AND mediator_user_id = $2
      ORDER BY id DESC
      LIMIT 1`,
    [threadId, mediatorUserId],
    PENDING_INTRO_QUERY_TIMEOUT_MS,
  );
  return result.rows[0]?.id ?? null;
}

/**
 * Tester 75902 (thread 65521, 25 Oct): the go-between's yes was recorded as a
 * no, he wrote „I never refused, I agreed to everything", and was told the
 * request was closed. The same go-between may turn his own no into a yes for a
 * day after it; the asker then hears the yes like any other. A no stays final
 * for anyone else, and a yes is never turned back into a no.
 */
const REVERSAL_WINDOW_HOURS = 24;

function isReversalToYes(status: string, action: IntroductionAction): boolean {
  return status === 'declined' && action === 'accept';
}

export async function resolveIntroductionRequest(
  mediatorUserId: string,
  target: { requestId?: number; requestRef?: string },
  action: IntroductionAction,
  opts: {
    response?: string;
    snoozeDays?: number;
    source: ResolveSource;
    /** Required on a MEDIATED accept — see IntroChannel. */
    channel?: IntroChannel;
  },
): Promise<ResolveOutcome> {
  const req = await loadRequestForMediator(mediatorUserId, target);
  if (req === null) return { ok: false, code: 'not_found', error: ERR_NOT_FOUND };

  if (action === 'snooze') {
    if (req.status !== 'pending') {
      return { ok: false, code: 'conflict', status: req.status, error: ERR_ALREADY_ANSWERED };
    }
    const days = Math.min(
      MAX_SNOOZE_DAYS,
      Math.max(MIN_SNOOZE_DAYS, opts.snoozeDays ?? DEFAULT_SNOOZE_DAYS),
    );
    const updated = await query<{ snoozed_until: string }>(
      `UPDATE introduction_requests
       SET snoozed_until = NOW() + ($2 || ' days')::interval
       WHERE id = $1 AND status = 'pending'
       RETURNING snoozed_until`,
      [req.id, days],
    );
    if (updated.rows.length === 0) {
      return { ok: false, code: 'conflict', error: ERR_ALREADY_ANSWERED };
    }
    void recordProductEvent(mediatorUserId, 'request_resolved', {
      action,
      source: opts.source,
      request_ref: req.request_ref,
      days,
    });
    await syncRequestThreads(req, action);
    return { ok: true, status: 'pending', snoozedUntil: updated.rows[0].snoozed_until };
  }

  const newStatus = action === 'accept' ? 'accepted' : 'declined';
  if (req.status === newStatus) return { ok: true, already: true, status: newStatus };
  if (req.status !== 'pending' && !isReversalToYes(req.status, action)) {
    return { ok: false, code: 'conflict', status: req.status, error: ERR_ALREADY_ANSWERED };
  }

  // status='pending' in the WHERE guards the race of two simultaneous answers:
  // exactly one wins; the loser sees rowCount 0 and reports the conflict.
  /**
   * ROW 251 — THE ACCEPTED INTRODUCTION LEARNS THE TARGET'S NUMBER HERE, AND
   * NOWHERE ELSE IT COULD.
   *
   * The row is „after the mediator's yes, the two assistants get a direct
   * channel". The wall in the way is `planAllows`, which matches on a PHONE and
   * refuses anyone the plan does not name — so an accepted introduction can
   * only lift that wall if it knows who, by number.
   *
   * MEASURED BEFORE WRITING THIS, because building the wall half first would
   * have fixed four cases and looked finished. Of every accepted introduction
   * there has ever been:
   *
   *     accepted                                   37
   *       carrying a target phone                  14
   *       carrying a requester task                13
   *       carrying BOTH, which is what the gate needs   4
   *
   * AND THE MISSING PHONE IS NOT AN OMISSION AT THE OTHER END. In a mediated
   * introduction the requester does not HAVE the number — that is the whole
   * reason they are asking a mediator — so `requestIntroduction` storing null
   * is the honest answer at that moment. Acceptance is the moment it becomes
   * known: the mediator is exactly the person who has it, because the target is
   * in THEIR phonebook, which is why they are the bridge.
   *
   * COALESCE, so a number already recorded is never overwritten — a direct
   * introduction resolved its phone at creation and that one is better evidence
   * than this lookup. Seven of the seven accepted rows that lack a phone and
   * carry a target user resolve through `UserPhone` today, so this is not a
   * hypothetical recovery.
   *
   * IT IS WRITTEN AND NEVER LOGGED. D149: a phone appears in a file as its last
   * four digits and never in full. This is a column, it is a join key for the
   * consent gate, and no line of this function prints it.
   */
  /**
   * ROW 251, THE LAST MILE — RESOLVING THE TARGET IN THE MEDIATOR'S OWN BOOK.
   *
   * MEASURED AFTER THE FIRST FIX RATHER THAN ASSUMED. Of the accepted, direct
   * introductions since it shipped: 3, of which ONE carried a number and TWO
   * carried neither a number nor a user id. So resolving from
   * `target_user_id` — the first fix — helps nobody in the commonest case,
   * because on a mediated request the requester typed a NAME. My „21 of 37" in
   * the earlier write-up was a right number to a wrong question.
   *
   * The mediator is the one person who certainly knows them: the target is in
   * THEIR phonebook, which is why they are the bridge, and they have just said
   * „yes, and hand the contact over".
   *
   * EXACTLY ONE MATCH OR NOTHING. A wrong match here hands a THIRD PERSON'S
   * NUMBER to somebody who asked to meet a different third person, which is not
   * a bug but a disclosure. `findContactPhonesByName` says in its own comment
   * that it „makes no ambiguity judgment itself" and leaves 0 / 1 / many to the
   * caller; this caller's judgement is that only 1 is an answer. Two
   * „Nino"s in the mediator's book and the row stays as it is, which is exactly
   * today's behaviour.
   */
  let resolvedFromMediator: string | null = null;
  // D709 (the founder, 7 Oct): a yes connects them and the mediator is never
  // asked how, so an accept that names no channel is the ordinary case — read
  // as `direct`, which degrades honestly when no number can be found.
  const channel: IntroChannel = opts.channel ?? INTRO_CHANNEL_WHEN_UNSAID;
  const readsAsDirect = channel === 'direct';
  if (action === 'accept' && readsAsDirect && !req.target_phone) {
    const matches = await findContactPhonesByName(String(mediatorUserId), req.target_name, 2);
    resolvedFromMediator = matches.length === 1 ? matches[0] : null;
    if (matches.length > 1) {
      // eslint-disable-next-line no-console
      console.log(
        `[intro] request ${req.id}: ${matches.length} contacts match that name — no number recorded`,
      );
    }
  }

  const updated = await query<{ target_phone: string | null }>(
    `UPDATE introduction_requests
     SET status = $1, mediator_response = $2, responded_at = NOW(), snoozed_until = NULL,
         responded_by_user_id = $4::int,
         intro_channel = COALESCE($5::text, intro_channel),
         target_phone = COALESCE(
           target_phone,
           (SELECT up.phone FROM "UserPhone" up
             WHERE up."userId" = introduction_requests.target_user_id
             LIMIT 1),
           -- The mediator's own saved spelling, so what the owner is shown
           -- reads like a number rather than a digit string.
           (SELECT ua.phone FROM "UserAlias" ua
             WHERE ua."contactId" = $4::int
               AND regexp_replace(ua.phone, '\\D', '', 'g') = $6::text
             LIMIT 1)
         )
     WHERE id = $3
       AND (status = 'pending'
            OR (status = 'declined' AND $1 = 'accepted'
                AND responded_by_user_id = $4::int
                AND responded_at > NOW() - make_interval(hours => $7::int)))
     RETURNING target_phone`,
    [
      newStatus,
      opts.response ?? null,
      req.id,
      mediatorUserId,
      action === 'accept' ? channel : null,
      resolvedFromMediator,
      REVERSAL_WINDOW_HOURS,
    ],
  );
  if ((updated.rowCount ?? 0) === 0) {
    return { ok: false, code: 'conflict', error: ERR_ALREADY_ANSWERED };
  }

  /**
   * ⚠️ `req` IS NOW STALE, and everything downstream reads it.
   *
   * It was loaded before the lookup above and before this UPDATE, so its
   * `target_phone` is null in precisely the case the lookup just solved. The
   * delivery path used to paper over that with a second, weaker lookup of its
   * own and get the answer wrong — see `deliverAcceptOutcome`.
   *
   * `RETURNING` rather than a re-read: the value comes from the same statement
   * that wrote it, so no other writer can land between the two and no second
   * query can disagree with the first.
   */
  const answered: RequestRow = {
    ...req,
    target_phone: updated.rows[0]?.target_phone ?? req.target_phone,
  };

  void recordProductEvent(mediatorUserId, 'request_resolved', {
    action,
    source: opts.source,
    request_ref: req.request_ref,
  });
  // The answer spends the card. See `dropIntroCard`.
  await dropIntroCard(mediatorUserId, req.id);
  // C9.7: the outcome as evidence — declined/accepted land at resolve time.
  void recordIntroOutcome(
    req.requester_user_id,
    req.id,
    action === 'accept' ? 'accepted' : 'declined',
  );
  // D49: an accepted introduction arms the requester's 3-day debrief. Best-
  // effort — the accept itself must never fail on this.
  if (action === 'accept') {
    await armIntroDebrief(String(req.requester_user_id), req.id, req.target_name).catch(
      (err: unknown) =>
        // eslint-disable-next-line no-console
        console.error('[debrief] intro arm failed:', (err as Error).message),
    );
    // An accepted introduction is warmth, on both sides, and it cost the
    // accepter something real (ticket 9 task 13.1, the founder's third
    // source). Best-effort: the accept stands whatever this does.
    void recordMutualWarmth(
      String(req.requester_user_id),
      String(mediatorUserId),
      'intro_accepted',
      `intro_${req.id}`,
    ).catch((err: unknown) =>
      // eslint-disable-next-line no-console
      console.error('[warmth] intro accept failed:', (err as Error).message),
    );
  }
  // A mediated accept must PRODUCE the introduction (task 16); a direct
  // accept's outcome is the target's own yes, already in outcomeMessage.
  let outcome: AcceptOutcome | undefined;
  if (action === 'accept' && req.mediator_user_id !== null) {
    const mediatorName = await query<{ name: string | null }>(
      'SELECT name FROM "User" WHERE id = $1 LIMIT 1',
      [req.mediator_user_id],
    );
    outcome = await deliverAcceptOutcome(
      // `answered`, not `req` — the row as the UPDATE left it. This is the
      // whole of rows 308, 309 and 316: `req.target_phone` is the value from
      // before the lookup, and reading it here told the mediator their own
      // contact could not be found.
      answered,
      mediatorName.rows[0]?.name?.trim() || 'შუამავალმა',
      channel,
    ).catch((err: unknown) => {
      // The accept itself must never fail on outcome delivery — log and
      // degrade to the plain acceptance message.
      // eslint-disable-next-line no-console
      console.error(
        `[intro] outcome delivery failed for request ${req.id}:`,
        (err as Error).message,
      );
      return undefined;
    });
  }
  const theRunSaysIt = opts.source === 'chat';
  const shownInGoalThread = await syncRequestThreads(
    req,
    action,
    opts.response,
    outcome,
    theRunSaysIt,
  );
  // After the outcome, so WhatsApp gets the answer itself, the number included.
  await notifyRequester(
    req,
    action === 'accept',
    await requesterAnswerText(req, action, opts.response, outcome),
  );
  // The wake is told what the other two messages were told — see AcceptOutcome.
  /**
   * A decline, or an accept whose outcome delivery failed, has no contact
   * state of its own. `kept_by_mediator` is the honest default for both: it is
   * the one branch that promises the owner nothing and sends them nowhere.
   */
  await wakeRequestersGoal(
    req,
    action === 'accept',
    outcome?.contactOutcome ?? 'kept_by_mediator',
    shownInGoalThread,
    opts.response,
    outcome?.replacesOutcomeLine === true,
  );
  // ...and when there is no goal to wake, the chat it was asked in is told.
  await tellTheChatItWasAskedIn(req, action, opts.response, outcome);
  return {
    ok: true,
    status: newStatus,
    ...(theRunSaysIt && { whatWasDone: mediatorCloseLine(action, outcome) }),
  };
}

/**
 * Row 232 — a stopped goal withdraws the introduction it asked for.
 *
 * The seat's 401, with the timestamps: goal 7262 was stopped at 14:36:16
 * („Nothing further will be sent"), and at 14:48 its request 1290 was still
 * `pending`, still in the mediator's `GET /requests` waiting list, its
 * incoming thread still reading „Needs your answer" — and at 14:44:42 the same
 * person was asked the same thing AGAIN, with Yes/No/Later, inside a brand-new
 * goal.
 *
 * An ASK on a stopped goal has been getting its note in four or five seconds
 * since Ticket 6 (`cancelAsksForTask`). An INTRODUCTION asks a bigger favour of
 * the same person and got nothing, because nothing connected the two tables —
 * the same gap `requester_task_id` was added to close for the ANSWER direction
 * and which nobody walked back the other way.
 *
 * Only `pending`: an accepted or declined request is finished, and rewriting a
 * mediator's answered thread to say it was withdrawn would be a lie about what
 * they did. Best-effort throughout — a stop must never fail because a thread
 * could not be written to.
 */
/**
 * One thread of a withdrawn request: the note, and a header that agrees.
 *
 * ROW 305 (b): a thread the request only SHARED is told the same note, but its
 * header is not the request's to set. The ask thread goes back to what its ask
 * says — the stop cancels that ask too, in its own pass, and closes the thread
 * then; and the goal thread is the stopped goal's, whose own stop line is the
 * header the owner should read.
 */
async function tellThreadTheRequestIsWithdrawn(
  thread: RequestThread,
  targetName: string,
): Promise<void> {
  const isIncoming = isMediatorSide(thread);
  if (!isIncoming && !isRequesterSide(thread)) return;
  const owner = String(thread.user_id);
  const language = await userLanguage(owner).catch(() => 'ka' as RunLanguage);
  await saveThreadMessage(
    thread.id,
    thread.user_id,
    'assistant',
    isIncoming
      ? introCancelledNote(language, targetName)
      : introWithdrawnByOwnerNote(language, targetName),
  ).catch(() => undefined);
  if (isSharedRequestThread(thread)) {
    if (isIncoming) {
      await setThreadStatus(owner, thread.id, await askThreadStatusAfterRequest(thread.id)).catch(
        () => undefined,
      );
    }
    return;
  }
  // Row 233's fault, not repeated here: the note and the header have to
  // agree, or „no longer needed" sits under „Needs your answer". Same
  // header on both sides, because it is the same fact about the request.
  await setThreadStatus(owner, thread.id, 'done', {
    statusLine: introCancelledLine(language),
  }).catch(() => undefined);
}

/**
 * 2873 (the tester's 45643): an introduction made from a conversation with no
 * goal behind it could not be taken back — „stop" found no goal, and the
 * request stayed open at the go-between. The owner's pending requests made
 * from that conversation without a goal are withdrawn the same way a stopped
 * goal's are, both sides told.
 */
export async function cancelGoallessIntroductionsFromThread(
  threadId: number,
  requesterUserId: string,
): Promise<number> {
  return withdrawRequests(
    `UPDATE introduction_requests
        SET status = 'cancelled'
      WHERE origin_thread_id = $1 AND requester_user_id = $2::int
        AND requester_task_id IS NULL AND status = 'pending'
      RETURNING id, mediator_user_id, target_name`,
    [threadId, requesterUserId],
    `conversation ${threadId}`,
  );
}

export async function cancelIntroductionRequestsForTask(taskId: number): Promise<number> {
  return withdrawRequests(
    `UPDATE introduction_requests
       SET status = 'cancelled'
       WHERE requester_task_id = $1 AND status = 'pending'
       RETURNING id, mediator_user_id, target_name`,
    [taskId],
    `stopped goal ${taskId}`,
  );
}

async function withdrawRequests(
  updateSql: string,
  params: readonly unknown[],
  what: string,
): Promise<number> {
  try {
    const cancelled = await query<{
      id: number;
      mediator_user_id: number | null;
      target_name: string;
    }>(
      /**
       * `responded_at` is deliberately left NULL: NOBODY RESPONDED. The
       * requester withdrew, and stamping a response time would make the row
       * read as answered — `getMyIntroRequests` shows anything resolved in the
       * last few days, and a withdrawal has no business in the list of what
       * came back.
       */
      updateSql,
      [...params],
    );
    /**
     * B31, 22 September — BOTH SIDES OF THE WITHDRAWAL, not one.
     *
     * This loop used to `continue` on a null mediator and then skip every
     * thread that was not the mediator's. So the person who stopped the goal
     * kept an outgoing-request chat reading „it has gone to them, they will
     * see it next time they open Netai and reply", with a smiling face, on
     * status „waiting", for good. Requests 1387 and 1453, cancelled 08:38 and
     * 08:52, still saying it at 09:25.
     *
     * A null mediator means there is no INCOMING thread to write — it never
     * meant there was nothing to do, and the requester's own thread exists
     * either way.
     *
     * Each side in ITS OWN owner's language: the two need not share one, and a
     * person let off a favour — or told their request is gone — in a script
     * they cannot read is worse off than one told nothing.
     */
    for (const row of cancelled.rows) {
      const threads = await getThreadsByIntroRequestId(row.id).catch(() => [] as RequestThread[]);
      for (const thread of threads) {
        await tellThreadTheRequestIsWithdrawn(thread, row.target_name);
      }
    }
    return cancelled.rowCount ?? cancelled.rows.length;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[intro] could not withdraw requests for ${what}:`, (err as Error).message);
    return 0;
  }
}

/**
 * Misho, 25 Oct (thread 65521): the go-between's yes was recorded as a no by a
 * guard that was wrong (fixed in 5d1f11bb), and on Misho's word that request is
 * turned into the yes it was. Only a request the go-between himself declined,
 * inside the same window his own correction has; it goes through the ordinary
 * accept, so the asker hears it like any other.
 */
export async function acceptDeclinedForMediator(requestId: number): Promise<ResolveOutcome> {
  const found = await query<{ mediator_user_id: number | null; mediator_response: string | null }>(
    `SELECT mediator_user_id, mediator_response FROM introduction_requests
      WHERE id = $1 AND status = 'declined' AND responded_by_user_id = mediator_user_id
      LIMIT 1`,
    [requestId],
  );
  const row = found.rows[0];
  if (row === undefined || row.mediator_user_id === null) {
    return { ok: false, code: 'not_found', error: ERR_NOT_FOUND };
  }
  return resolveIntroductionRequest(String(row.mediator_user_id), { requestId }, 'accept', {
    source: 'admin',
    ...(row.mediator_response !== null && { response: row.mediator_response }),
  });
}

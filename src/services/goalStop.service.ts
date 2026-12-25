import { query } from '../db/postgres/client';
import { Task, updateTask, getGoalOnThread } from './taskStore.service';
import { ASKED_AS_THE_ASKER_SAVED_THEM } from './savedNameSql';
import { cancelAsksForTask, getAskByThread } from './taskAsks.service';
import {
  cancelGoallessIntroductionsFromThread,
  cancelIntroductionRequestsForTask,
} from './introduction.service';
import { setThreadStatus } from './threadStatus.service';
import { getThread, saveThreadMessage, clearStoredChoices, Thread } from './threads.service';
import { markThreadStopped } from './stoppedRuns';
import { emitChoicesCleared, emitThreadUpdated } from './sse.service';
import { deliverOwedWhatsappReply } from './whatsappReplies.service';
import { RunLanguage, STOPPED_STATUS_LINE } from './runLanguage';

const QUERY_TIMEOUT_MS = 5_000;

/**
 * The owner's kill switch, in one place.
 *
 * Ticket 20 row 113: the header button posted `/tasks/<THREAD id>/stop`, got a
 * 404 nobody saw, and left the owner believing a running goal had stopped while
 * it kept working and kept waking. The frontend has no goal id in the chat view
 * — they checked their thread object and it carries id, type, title,
 * last_message, updated_at, status, status_line, is_task and request_ref, and
 * nothing else — so they asked for a thread-keyed route.
 *
 * Two routes, one behaviour. Written here rather than copied into the second
 * one, because two stop paths that drift apart is a worse bug than the one
 * being fixed: the version that forgot to cancel the asks would go on writing
 * to real people after the owner stopped the goal.
 *
 * Deliberately NOT solved by letting `/tasks/:id/stop` accept either kind of
 * id. A thread id and a task id can collide inside one account, and a stop
 * route that guesses which one it was handed could stop the WRONG goal. The
 * frontend reached the same conclusion independently: better a visible failure
 * than a silent wrong action.
 */
export interface GoalStopped {
  readonly stopped: boolean;
  readonly goal_id: number | null;
  /** Present only when there was nothing to stop. */
  readonly reason?: 'no_open_goal';
  /**
   * The line written into the thread, when one was — absent on a second press
   * and on a goal with no thread.
   *
   * Returned rather than kept private because the caller has to be able to SHOW
   * it. Thread 16840, 19:49: the stop was right, the row was right, and the
   * open page sat on „working…" for over two minutes with the line invisible
   * until a reload. A stop nobody can see is the row this whole file exists for.
   */
  readonly said?: string;
}

/**
 * The line the thread gets when the BUTTON stops a goal.
 *
 * Row 113, third pass. The tester's read of 41df5de: goal 4456 on thread 16602
 * went to stage stopped, status closed, the button left the header — and the
 * thread said nothing at all. A goal that stops in silence is indistinguishable
 * from a goal that stopped for some other reason, or from a button that did
 * nothing; the typed stop names what it stopped, and the button now does too.
 *
 * The count of cancelled asks is in it because it is the part the owner cannot
 * see: „I stopped it" reads very differently to someone who has three questions
 * out in their name than to someone who has none, and those three people have
 * just been told the question is off.
 */
/**
 * Row 155's other half, the seat's #4061 (h): „everything the SERVER writes —
 * stop confirmations, plan cards, web blocks, button labels — is Georgian in
 * an English thread."
 *
 * The model's own replies hold their language in both directions; the fixed
 * strings never did, because nothing handed them one. The run knows its
 * language (RUN_STRINGS has followed it since Ticket 6 task 22) and this
 * simply joins that, rather than inventing a second mechanism.
 *
 * Georgian stays the default for a caller that cannot say — a wrong-language
 * line is a blemish, and a missing stop line is row 113.
 */
const STOPPED: Record<RunLanguage, (title: string, asks: number) => string> = {
  ka: (title, asks) => {
    const head = `შევაჩერე: ${title}`;
    if (asks <= 0) return `${head}. ახალი არაფერი გაიგზავნება.`;
    const said =
      asks === 1
        ? 'ერთი გაგზავნილი კითხვა გავაუქმე და იმ ადამიანს ვაცნობე'
        : `${asks} გაგზავნილი კითხვა გავაუქმე და იმ ადამიანებს ვაცნობე`;
    return `${head}. ${said}. ახალი არაფერი გაიგზავნება.`;
  },
  en: (title, asks) => {
    const head = `Stopped: ${title}`;
    if (asks <= 0) return `${head}. Nothing further will be sent.`;
    const said =
      asks === 1
        ? 'I cancelled the one question already sent and told that person'
        : `I cancelled the ${asks} questions already sent and told those people`;
    return `${head}. ${said}. Nothing further will be sent.`;
  },
  ru: (title, asks) => {
    const head = `Остановил: ${title}`;
    if (asks <= 0) return `${head}. Больше ничего не отправится.`;
    const said =
      asks === 1
        ? 'Отменил один уже отправленный вопрос и сообщил тому человеку'
        : `Отменил ${asks} уже отправленных вопроса и сообщил тем людям`;
    return `${head}. ${said}. Больше ничего не отправится.`;
  },
  es: (title, asks) => {
    const head = `Detenido: ${title}`;
    if (asks <= 0) return `${head}. No se enviará nada más.`;
    const said =
      asks === 1
        ? 'Cancelé la pregunta que ya estaba enviada y avisé a esa persona'
        : `Cancelé las ${asks} preguntas ya enviadas y avisé a esas personas`;
    return `${head}. ${said}. No se enviará nada más.`;
  },
};

export function stoppedLine(
  title: string,
  cancelledAsks: number,
  language: RunLanguage = 'ka',
): string {
  return STOPPED[language](title, cancelledAsks);
}

/** The caption a stopped thread carries in the list. */

/**
 * Close the goal, cancel every unanswered ask (the recipients get an honest
 * „no longer needed" line), say so in the thread and settle it. Idempotent:
 * stopping a goal that is already closed succeeds, and — the part that has to
 * be deliberate — says nothing a second time. The tester presses the button
 * twice on purpose, and two identical „I stopped it" lines would be row 157
 * again in miniature.
 */
export async function stopGoal(
  userId: string,
  task: Task,
  language: RunLanguage = 'ka',
  /** False when the reply that goes out already says it stopped (#7236). */
  announce = true,
): Promise<GoalStopped> {
  const wasOpen = task.status !== 'closed';
  // Row 113 fourth pass, and FIRST in this function on purpose: a run that is
  // working right now must learn it has been stopped before anything else
  // takes a turn. Closing the row took four awaits to reach the thread, and in
  // that window the run had already written its next line.
  if (task.thread_id !== null) markThreadStopped(task.thread_id);
  if (wasOpen) {
    // 'stopped', not the default null: row 147 put this column in so a closed
    // row could say HOW it closed, and the button — the most explicit stop
    // there is — was the one path still leaving it empty. Goal 4588's row read
    // closed_as null while 4555's, stopped by a typed line, read 'stopped'.
    await updateTask(userId, task.id, 'closed', 'stopped_by_user', 'stopped');
  }
  const cancelledAsks = await cancelAsksForTask(task.id);
  /**
   * Row 232. The asks were let off and the INTRODUCTION was not: goal 7262's
   * request sat pending in its mediator's waiting list twelve minutes after
   * the owner had stopped the goal, and the same person was asked the same
   * thing again inside a new one. An introduction asks a bigger favour than a
   * question does; it cannot be the one that goes unwithdrawn.
   *
   * Not folded into the count the owner is shown below — that line says how
   * many QUESTIONS were cancelled, and quietly changing what a number means is
   * how a true sentence becomes a wrong one.
   */
  await cancelIntroductionRequestsForTask(task.id);
  let said: string | undefined;
  if (task.thread_id !== null) {
    if (wasOpen && announce) {
      said = stoppedLine(task.title, cancelledAsks, language);
      await saveThreadMessage(task.thread_id, Number(userId), 'assistant', said).catch(
        () => undefined,
      );
      /**
       * 25 Dec: a member typed a stop in WhatsApp. The goal stopped and the
       * run's own reply was dropped as a reply to a stopped goal, so WhatsApp
       * heard nothing. This line is the answer to that stop; a stop asked from
       * WhatsApp hears it there. A button stop owes no WhatsApp reply, so
       * nothing goes.
       */
      await deliverOwedWhatsappReply(Number(userId), task.thread_id, said);
    }
    // Row 113: the plan's approve button stayed on the live screen after the
    // stop line and only went on reload (thread 16798). A tap on it would have
    // approved a plan for a goal that was already closed.
    emitChoicesCleared(userId, task.thread_id);
    /**
     * And off the STORED rows, which is the half the event cannot reach.
     *
     * The founder's ruling of 17 September, the part he called the worse of
     * the two: a stopped goal's plan must not remain approvable, because
     * approving it starts writing to real people. Thread 16906 showed the
     * button alive on a plan whose goal was already stopped — the event
     * cleared one screen, the labels live on the message row, and a reload or
     * a second device brings them straight back.
     *
     * Best-effort like everything else here: a goal that stopped and failed to
     * tidy its buttons is better than a stop that fails.
     */
    void clearStoredChoices(task.thread_id).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error(`[stop] could not clear buttons on thread ${task.thread_id}:`, err);
    });
    void setThreadStatus(userId, task.thread_id, 'done', {
      statusLine: STOPPED_STATUS_LINE[language],
    });
    // #1919: every device moves it to „stopped, still current" without a reload.
    emitThreadUpdated(userId, { id: task.thread_id, goal_stopped: true, goal_stopped_open: true });
  }
  return said === undefined
    ? { stopped: true, goal_id: task.id }
    : { stopped: true, goal_id: task.id, said };
}

/** What the routes answer when the thread carries no goal that could be running. */
export const NOTHING_TO_STOP: GoalStopped = {
  stopped: false,
  goal_id: null,
  reason: 'no_open_goal',
};

/**
 * Stop whatever goal is running on a THREAD the owner holds.
 *
 * `null` means „this is not a thread of theirs" and is the routes' 404; it is
 * kept distinct from NOTHING_TO_STOP on purpose, because „no such thread" and
 * „your thread, nothing running on it" are different things to show a person
 * and were being collapsed into one 404 before row 113.
 *
 * Ownership is checked on the thread first. The goal lookup is keyed on the
 * thread id alone, so checking after would let one account's thread id reach
 * another account's goal.
 */
export async function stopGoalOnThread(
  userId: string,
  threadId: number,
  language: RunLanguage = 'ka',
): Promise<GoalStopped | null> {
  const thread = await getThread(threadId, userId);
  if (!thread) return null;
  /**
   * The thread's goal WHATEVER its status, and the seat asked me to check this
   * route for the same fault the typed one had (17 September, P0).
   *
   * It did not have that fault — it has never acted on another goal, because
   * it is keyed on the thread and cannot see anything else. What it had is the
   * other half: `getOpenTaskByThread` answers null for a PAUSED goal, so the
   * button said „nothing to stop" on a goal that was plainly there. And a
   * paused goal's chat shows no stop button at all, which is how the owner was
   * left with only the typed line — the dangerous one.
   *
   * A closed goal still answers NOTHING_TO_STOP: there is genuinely nothing
   * left to stop, and stopGoal would write a second line for a goal that was
   * already stopped once.
   */
  const task = await getGoalOnThread(threadId);
  if (!task || task.status === 'closed') {
    if (thread.status === 'working')
      return stopTheWorkOnly(userId, threadId, language, thread.type);
    const withdrawn = await introductionsWithdrawnLine(userId, threadId, language);
    if (withdrawn === null) return NOTHING_TO_STOP;
    await saveThreadMessage(threadId, Number(userId), 'assistant', withdrawn);
    return { stopped: true, goal_id: null, said: withdrawn };
  }
  return stopGoal(userId, task, language);
}

/**
 * 2873 (the tester's 45643): an introduction asked for in a conversation with
 * no goal could not be taken back — „stop" answered „no goal to stop" and the
 * request stayed open at the go-between. A stop that finds no goal withdraws
 * the owner's pending goal-less introductions from this conversation, and the
 * line says so; null when there were none.
 */
export async function introductionsWithdrawnLine(
  userId: string,
  threadId: number,
  language: RunLanguage,
): Promise<string | null> {
  const count = await cancelGoallessIntroductionsFromThread(threadId, userId);
  if (count === 0) return null;
  return (count === 1 ? INTRO_WITHDRAWN_LINE : INTROS_WITHDRAWN_LINE)[language];
}

export const INTRO_WITHDRAWN_LINE: Record<RunLanguage, string> = {
  ka: 'ამ საუბრიდან გაგზავნილი გაცნობის თხოვნა გავაუქმე და შუამავალს ვაცნობე.',
  en: 'I withdrew the introduction request sent from this conversation and told the go-between.',
  ru: 'Я отозвал просьбу о знакомстве из этого разговора и сообщил посреднику.',
  es: 'Retiré la solicitud de presentación enviada desde esta conversación y avisé al intermediario.',
};

export const INTROS_WITHDRAWN_LINE: Record<RunLanguage, string> = {
  ka: 'ამ საუბრიდან გაგზავნილი გაცნობის თხოვნები გავაუქმე და შუამავლებს ვაცნობე.',
  en: 'I withdrew the introduction requests sent from this conversation and told the go-betweens.',
  ru: 'Я отозвал просьбы о знакомстве из этого разговора и сообщил посредникам.',
  es: 'Retiré las solicitudes de presentación enviadas desde esta conversación y avisé a los intermediarios.',
};

/**
 * #2344 (the tester's run 3, conversation 42172): Stop pressed four seconds
 * into „find me a good architect" — no goal yet, only a search — answered „no
 * open goal", and the search went on and delivered its answer. The button now
 * stops the run itself, the way a typed stop already did: the thread is marked
 * so the run is withheld at its next step, settled, and told so in its language.
 */
export const RUN_STOPPED_LINE: Record<RunLanguage, string> = {
  ka: 'შევაჩერე — ძებნა აღარ გაგრძელდება.',
  en: 'Stopped — the search will not go on.',
  ru: 'Остановил — поиск дальше не идёт.',
  es: 'Detenido — la búsqueda no continúa.',
};

async function stopTheWorkOnly(
  userId: string,
  threadId: number,
  language: RunLanguage,
  threadType: Thread['type'],
): Promise<GoalStopped> {
  markThreadStopped(threadId);
  const said = RUN_STOPPED_LINE[language];
  await saveThreadMessage(threadId, Number(userId), 'assistant', said);
  const status = (await questionStillOwed(threadId, threadType)) ? 'needs_you' : 'done';
  void setThreadStatus(userId, threadId, status, { statusLine: null });
  return { stopped: true, goal_id: null, said };
}

/**
 * Stop on a HELPER's chat stops the search, not the question.
 *
 * The tester's 73927 (23 Oct, a real helper on an iPhone): the return key sent
 * half a list of brokers, the search started, he pressed Stop twice — and the
 * chat moved to „done" while the question he was answering was still open.
 * The question stays with him; so does the chat, until he answers or declines.
 */
async function questionStillOwed(threadId: number, threadType: Thread['type']): Promise<boolean> {
  if (threadType !== 'incoming_ask') return false;
  const ask = await getAskByThread(threadId);
  return ask?.status === 'sent';
}

/**
 * „There is no goal to stop in this conversation" — the server's own answer
 * when the chat carries none, in the language the owner typed in.
 *
 * Row 113's ninth pass made this the run's whole reply, so it is the only
 * sentence the owner gets. A correct answer in the wrong alphabet is a poor
 * way to end an exchange that began with them asking for something to stop.
 */
export const NOTHING_TO_STOP_LINE: Record<RunLanguage, string> = {
  ka: 'ამ საუბარში გასაჩერებელი მიზანი არ არის.',
  en: 'There is no goal to stop in this conversation.',
  ru: 'В этом разговоре нет цели, которую можно остановить.',
  es: 'En esta conversación no hay ninguna meta que detener.',
};

/** „<title> is already stopped" — the second press, or a goal closed elsewhere. */
export function alreadyStoppedLine(title: string, language: RunLanguage): string {
  switch (language) {
    case 'en':
      return `"${title}" is already stopped. Nothing further is going out.`;
    case 'ru':
      return `«${title}» уже остановлена. Больше ничего не отправляется.`;
    case 'es':
      return `«${title}» ya está detenida. No se está enviando nada más.`;
    default:
      return `„${title}" უკვე შეჩერებულია — ახალი არაფერი მიდის.`;
  }
}

/**
 * #1919 (phone report point 96): a stopped goal stays in the current list,
 * marked stopped, until its owner either picks it up again or closes it.
 */
export type StoppedGoalAction =
  | { readonly ok: true; readonly goal_id: number }
  | { readonly ok: false; readonly reason: 'not_found' | 'not_stopped' };

const CANCELLED_ASKS_TOLD = 5;

/** The unanswered questions the goal's stop cancelled, newest first, named as the owner saved them. */
async function askedBeforeTheStop(taskId: number): Promise<{ name: string; question: string }[]> {
  const result = await query<{ name: string | null; question: string }>(
    `SELECT ${ASKED_AS_THE_ASKER_SAVED_THEM} AS name, ta.question
       FROM task_asks ta
      WHERE ta.task_id = $1 AND ta.status = 'cancelled' AND ta.answered_at IS NULL
      ORDER BY ta.id DESC
      LIMIT ${CANCELLED_ASKS_TOLD}`,
    [taskId],
    QUERY_TIMEOUT_MS,
  );
  return result.rows.map((r) => ({ name: r.name ?? 'კონტაქტი', question: r.question }));
}

/** What the woken run is told: it was picked up again, and what the stop had cancelled. */
export function resumedEvent(cancelled: readonly { name: string; question: string }[]): string {
  const asked =
    cancelled.length > 0
      ? 'გაჩერებამ ეს კითხვები გააუქმა, პასუხი არ მოსულა:\n' +
        cancelled.map((c) => `• ${c.name}: „${c.question}"`).join('\n') +
        '\nვისაც ჯერ კიდევ შეეფერება, ხელახლა მისწერე კითხვის გაგზავნის ხელსაწყოთი. '
      : 'გაჩერებამდე გაგზავნილი, უპასუხო კითხვა არ ყოფილა. ';
  return (
    'მფლობელმა გაჩერებული მიზანი განაახლა — ის ისევ ღიაა და გეგმა ძალაშია. ' +
    asked +
    'შემდეგ გეგმის შემდეგი ნაბიჯი გადადგი. ბოლოს ერთი სტრიქონი მფლობელს: რა გააკეთე ახლა. ' +
    'არასოდეს თქვა, რომ ვინმეს მისწერე, თუ ხელსაწყომ ის არ გაგზავნა.'
  );
}

const RESUMED_LINE: Readonly<Record<RunLanguage, (title: string) => string>> = {
  ka: (title) => `„${title}" განვაახლე — ვაგრძელებ.`,
  en: (title) => `"${title}" is back on — I'm carrying on.`,
  ru: (title) => `«${title}» снова в работе — продолжаю.`,
  es: (title) => `«${title}» está en marcha de nuevo — sigo con ello.`,
};

/**
 * 5283 (Lika, 15 Oct, re #1919): a PAUSED goal had no way back but the typed
 * „restore task" — the resume button answered „not stopped". Paused is not
 * finished: it resumes the same way. Closing for good stays a stopped goal's only.
 */
export enum Resumable {
  StoppedOnly = 'stopped_only',
  StoppedOrPaused = 'stopped_or_paused',
}

/** The thread's goal, when it is one its owner stopped (or paused, when asked) and has not closed. */
async function stoppedGoalOn(
  userId: string,
  threadId: number,
  which: Resumable = Resumable.StoppedOnly,
): Promise<Task | 'none' | 'not_stopped'> {
  const thread = await getThread(threadId, userId);
  if (!thread) return 'none';
  const task = await getGoalOnThread(threadId);
  if (!task) return 'none';
  const stopped = await query<{ id: number }>(
    `SELECT id FROM tasks
      WHERE id = $1
        AND ((status = 'closed' AND closed_as = 'stopped') OR ($2::boolean AND status = 'paused'))`,
    [task.id, which === Resumable.StoppedOrPaused],
    QUERY_TIMEOUT_MS,
  );
  return stopped.rows.length > 0 ? task : 'not_stopped';
}

/** Picks a stopped goal up again: open, waiting, and woken with an event that says so. */
export async function resumeStoppedGoal(
  userId: string,
  threadId: number,
  language: RunLanguage,
): Promise<StoppedGoalAction> {
  const task = await stoppedGoalOn(userId, threadId, Resumable.StoppedOrPaused);
  if (task === 'none') return { ok: false, reason: 'not_found' };
  if (task === 'not_stopped') return { ok: false, reason: 'not_stopped' };
  await updateTask(userId, task.id, 'open');
  await query(
    `UPDATE tasks SET stop_dismissed_at = NULL WHERE id = $1`,
    [task.id],
    QUERY_TIMEOUT_MS,
  );
  await saveThreadMessage(
    threadId,
    Number(userId),
    'assistant',
    RESUMED_LINE[language](task.title),
  );
  await setThreadStatus(userId, threadId, 'waiting');
  emitThreadUpdated(userId, {
    id: threadId,
    goal_stopped: false,
    goal_stopped_open: false,
    goal_paused: false,
  });
  const event = resumedEvent(await askedBeforeTheStop(task.id));
  void import('./taskEngine.service').then(({ wakeAfterResume }) =>
    wakeAfterResume(task.id, event),
  );
  return { ok: true, goal_id: task.id };
}

/** The owner closes a stopped goal for good: it moves to the finished list. */
export async function dismissStoppedGoal(
  userId: string,
  threadId: number,
): Promise<StoppedGoalAction> {
  const task = await stoppedGoalOn(userId, threadId);
  if (task === 'none') return { ok: false, reason: 'not_found' };
  if (task === 'not_stopped') return { ok: false, reason: 'not_stopped' };
  await query(
    `UPDATE tasks SET stop_dismissed_at = COALESCE(stop_dismissed_at, NOW()) WHERE id = $1`,
    [task.id],
    QUERY_TIMEOUT_MS,
  );
  emitThreadUpdated(userId, { id: threadId, goal_stopped_open: false });
  return { ok: true, goal_id: task.id };
}

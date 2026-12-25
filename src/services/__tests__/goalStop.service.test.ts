jest.mock('../taskStore.service', () => ({
  updateTask: jest.fn(),
  getGoalOnThread: jest.fn(),
  __esModule: true,
}));
jest.mock('../taskAsks.service', () => ({
  cancelAsksForTask: jest.fn(),
  getAskByThread: jest.fn(),
  __esModule: true,
}));
jest.mock('../introduction.service', () => ({
  cancelIntroductionRequestsForTask: jest.fn(),
  cancelGoallessIntroductionsFromThread: jest.fn(),
  __esModule: true,
}));
jest.mock('../threadStatus.service', () => ({ setThreadStatus: jest.fn(), __esModule: true }));
jest.mock('../sse.service', () => ({
  emitChoicesCleared: jest.fn(),
  emitThreadUpdated: jest.fn(),
  __esModule: true,
}));
jest.mock('../whatsappReplies.service', () => ({
  deliverOwedWhatsappReply: jest.fn(),
  __esModule: true,
}));
jest.mock('../threads.service', () => ({
  getThread: jest.fn(),
  saveThreadMessage: jest.fn(),
  clearStoredChoices: jest.fn(),
  __esModule: true,
}));

import { updateTask, getGoalOnThread, Task } from '../taskStore.service';
import { cancelAsksForTask, getAskByThread, IncomingAsk } from '../taskAsks.service';
import {
  cancelGoallessIntroductionsFromThread,
  cancelIntroductionRequestsForTask,
} from '../introduction.service';
import { setThreadStatus } from '../threadStatus.service';
import { getThread, saveThreadMessage, clearStoredChoices, Thread } from '../threads.service';
import { emitChoicesCleared } from '../sse.service';
import { deliverOwedWhatsappReply } from '../whatsappReplies.service';
import { noteRunStart, runWasStopped } from '../stoppedRuns';
import {
  INTRO_WITHDRAWN_LINE,
  INTROS_WITHDRAWN_LINE,
  NOTHING_TO_STOP,
  NOTHING_TO_STOP_LINE,
  RUN_STOPPED_LINE,
  alreadyStoppedLine,
  stopGoal,
  stopGoalOnThread,
  stoppedLine,
} from '../goalStop.service';

const mockUpdate = updateTask as jest.MockedFunction<typeof updateTask>;
const mockCancel = cancelAsksForTask as jest.MockedFunction<typeof cancelAsksForTask>;
const mockThread = setThreadStatus as jest.MockedFunction<typeof setThreadStatus>;
const mockGetThread = getThread as jest.MockedFunction<typeof getThread>;
const mockOpenTask = getGoalOnThread as jest.MockedFunction<typeof getGoalOnThread>;
const mockSay = saveThreadMessage as jest.MockedFunction<typeof saveThreadMessage>;
const mockClear = emitChoicesCleared as jest.MockedFunction<typeof emitChoicesCleared>;
const mockClearStored = clearStoredChoices as jest.MockedFunction<typeof clearStoredChoices>;
const mockWithdrawGoalless = cancelGoallessIntroductionsFromThread as jest.MockedFunction<
  typeof cancelGoallessIntroductionsFromThread
>;
const mockWithdrawForTask = cancelIntroductionRequestsForTask as jest.MockedFunction<
  typeof cancelIntroductionRequestsForTask
>;

function task(over: Partial<Task> = {}): Task {
  return {
    id: 2872,
    status: 'open',
    thread_id: 14719,
    title: 'კარგი ვეტერინარი თბილისში',
    ...over,
  } as Task;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCancel.mockResolvedValue(0);
  mockSay.mockResolvedValue(undefined as never);
  mockClearStored.mockResolvedValue(0);
  mockWithdrawGoalless.mockResolvedValue(0);
  mockWithdrawForTask.mockResolvedValue(0);
});

/**
 * Ticket 20 row 113. The header button posted the THREAD id to a route keyed on
 * the GOAL id, 404'd, and the 404 was shown to nobody — so the owner believed a
 * running goal had stopped while it kept working and kept waking.
 *
 * The frontend has no goal id in the chat view, so there are now two routes.
 * These tests exist because two stop paths that drift apart would be a worse
 * bug than the one being fixed: the copy that forgot to cancel the asks would
 * go on writing to real people after the owner had stopped the goal.
 */
describe('stopping a goal, from either route', () => {
  it('closes the goal, cancels the asks, and settles the thread', async () => {
    const out = await stopGoal('501', task());

    expect(mockUpdate).toHaveBeenCalledWith('501', 2872, 'closed', 'stopped_by_user', 'stopped');
    expect(mockCancel).toHaveBeenCalledWith(2872);
    expect(mockThread).toHaveBeenCalledWith('501', 14719, 'done', {
      statusLine: 'შეჩერებულია',
    });
    // `said` is the line the owner must be SHOWN, not only stored: thread
    // 16840 held a correct stop line the open page never rendered.
    expect(out).toEqual({
      stopped: true,
      goal_id: 2872,
      said: stoppedLine('კარგი ვეტერინარი თბილისში', 0),
    });
  });

  // 25 Dec: a stop typed in WhatsApp stopped the goal and the member heard nothing.
  it('hands the stop line to a WhatsApp reply the thread may be owed', async () => {
    await stopGoal('501', task());
    expect(deliverOwedWhatsappReply).toHaveBeenCalledWith(
      501,
      14719,
      stoppedLine('კარგი ვეტერინარი თბილისში', 0),
    );
  });

  it('owes WhatsApp nothing for a goal that was already closed', async () => {
    await stopGoal('501', task({ status: 'closed' }));
    expect(deliverOwedWhatsappReply).not.toHaveBeenCalled();
  });

  it('CANCELS THE ASKS even when the goal was already closed', async () => {
    // The half that matters: a goal closed by another route may still have
    // questions sitting unanswered on other people's phones.
    await stopGoal('501', task({ status: 'closed' }));

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockCancel).toHaveBeenCalledWith(2872);
  });

  it('is idempotent — stopping a closed goal still reports stopped, and says nothing', async () => {
    // No `said`: there is no second line to write and so none to show.
    expect(await stopGoal('501', task({ status: 'closed' }))).toEqual({
      stopped: true,
      goal_id: 2872,
    });
  });

  it('survives a goal with no thread of its own', async () => {
    await stopGoal('501', task({ thread_id: null }));
    expect(mockThread).not.toHaveBeenCalled();
    expect(mockCancel).toHaveBeenCalledWith(2872);
  });

  it('the nothing-to-stop answer is distinguishable from a stop', () => {
    expect(NOTHING_TO_STOP.stopped).toBe(false);
    expect(NOTHING_TO_STOP.reason).toBe('no_open_goal');
    expect(NOTHING_TO_STOP.goal_id).toBeNull();
  });
});

/**
 * Row 113 second pass — the thread-keyed path both routes now share.
 *
 * The three answers are kept apart deliberately: „not your thread" is a 404,
 * „your thread, nothing running" is a 200 the screen can explain, and a stop is
 * a stop. Collapsing the first two into one 404 is how the header button's
 * failure stayed invisible in the first place.
 */
describe('stopGoalOnThread', () => {
  it('refuses a thread that is not the caller’s, without ever reading a goal', async () => {
    mockGetThread.mockResolvedValue(null);

    expect(await stopGoalOnThread('501', 16240)).toBeNull();
    // The point of the order: the goal lookup is keyed on the thread id alone,
    // so reaching it at all would already have crossed an account boundary.
    expect(mockOpenTask).not.toHaveBeenCalled();
  });

  it('answers nothing-to-stop on the owner’s own thread with no open goal', async () => {
    mockGetThread.mockResolvedValue({ id: 16240 } as Thread);
    mockOpenTask.mockResolvedValue(null);

    expect(await stopGoalOnThread('501', 16240)).toEqual(NOTHING_TO_STOP);
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockSay).not.toHaveBeenCalled();
  });

  // 2873 (the tester's 45643): an introduction asked for with no goal behind it.
  it('withdraws a goal-less introduction from this conversation and says so', async () => {
    mockGetThread.mockResolvedValue({ id: 44221 } as Thread);
    mockOpenTask.mockResolvedValue(null);
    mockWithdrawGoalless.mockResolvedValue(1);

    const out = await stopGoalOnThread('501', 44221, 'ka');

    expect(mockWithdrawGoalless).toHaveBeenCalledWith(44221, '501');
    expect(out).toEqual({ stopped: true, goal_id: null, said: INTRO_WITHDRAWN_LINE.ka });
    expect(mockSay).toHaveBeenCalledWith(44221, 501, 'assistant', INTRO_WITHDRAWN_LINE.ka);
  });

  it('names several withdrawn introductions in the plural, in the owner’s language', async () => {
    mockGetThread.mockResolvedValue({ id: 44221 } as Thread);
    mockOpenTask.mockResolvedValue(null);
    mockWithdrawGoalless.mockResolvedValue(2);

    const out = await stopGoalOnThread('501', 44221, 'en');

    expect(out?.said).toBe(INTROS_WITHDRAWN_LINE.en);
  });

  it('leaves introductions alone while a goal is there to stop', async () => {
    mockGetThread.mockResolvedValue({ id: 14719 } as Thread);
    mockOpenTask.mockResolvedValue(task());

    await stopGoalOnThread('501', 14719);

    expect(mockWithdrawGoalless).not.toHaveBeenCalled();
    expect(mockWithdrawForTask).toHaveBeenCalledWith(2872);
  });

  // #2344 (the tester's run 3, 42172): Stop during a search with no goal yet.
  it('stops the run itself when the thread is working and no goal is open yet', async () => {
    mockGetThread.mockResolvedValue({ id: 42172, status: 'working' } as Thread);
    mockOpenTask.mockResolvedValue(null);
    noteRunStart('run-before-the-stop');

    const out = await stopGoalOnThread('501', 42172, 'ka');

    expect(out).toEqual({ stopped: true, goal_id: null, said: RUN_STOPPED_LINE.ka });
    expect(runWasStopped(42172, 'run-before-the-stop')).toBe(true);
    expect(mockSay).toHaveBeenCalledWith(42172, 501, 'assistant', RUN_STOPPED_LINE.ka);
    expect(mockThread).toHaveBeenCalledWith('501', 42172, 'done', { statusLine: null });
  });

  // The tester's 73927: Stop on a helper's chat while the question is still open.
  it('keeps a helper chat with an open question waiting on the helper', async () => {
    mockGetThread.mockResolvedValue({
      id: 63856,
      status: 'working',
      type: 'incoming_ask',
    } as Thread);
    mockOpenTask.mockResolvedValue(null);
    (getAskByThread as jest.MockedFunction<typeof getAskByThread>).mockResolvedValue({
      id: 27127,
      status: 'sent',
    } as IncomingAsk);

    const out = await stopGoalOnThread('1036', 63856, 'ka');

    expect(out.said).toBe(RUN_STOPPED_LINE.ka);
    expect(mockThread).toHaveBeenCalledWith('1036', 63856, 'needs_you', { statusLine: null });
  });

  it('closes a helper chat whose question is already answered', async () => {
    mockGetThread.mockResolvedValue({
      id: 63857,
      status: 'working',
      type: 'incoming_ask',
    } as Thread);
    mockOpenTask.mockResolvedValue(null);
    (getAskByThread as jest.MockedFunction<typeof getAskByThread>).mockResolvedValue({
      id: 27128,
      status: 'answered',
    } as IncomingAsk);

    await stopGoalOnThread('1036', 63857, 'ka');

    expect(mockThread).toHaveBeenCalledWith('1036', 63857, 'done', { statusLine: null });
  });

  it('stops the goal the thread holds, asks and all', async () => {
    mockGetThread.mockResolvedValue({ id: 14719 } as Thread);
    mockOpenTask.mockResolvedValue(task());

    expect(await stopGoalOnThread('501', 14719)).toMatchObject({ stopped: true, goal_id: 2872 });
    expect(mockUpdate).toHaveBeenCalledWith('501', 2872, 'closed', 'stopped_by_user', 'stopped');
    expect(mockCancel).toHaveBeenCalledWith(2872);
  });
});

/**
 * Row 113 third pass — the button's stop says what it stopped.
 *
 * The tester's read of 41df5de on goal 4456 / thread 16602: stage stopped,
 * status closed, the button gone from the header, and not one line in the
 * thread. A stop nobody can see in the conversation is indistinguishable from a
 * button that did nothing.
 */
describe('stoppedLine', () => {
  it('names the goal', () => {
    expect(stoppedLine('კარგი ვეტერინარი თბილისში', 0)).toContain('კარგი ვეტერინარი თბილისში');
  });

  it('says nothing about asks when there were none', () => {
    expect(stoppedLine('X', 0)).not.toMatch(/კითხვა/);
  });

  it('counts the people who were told, because the owner cannot see them', () => {
    expect(stoppedLine('X', 1)).toContain('ერთი გაგზავნილი კითხვა');
    expect(stoppedLine('X', 3)).toContain('3 გაგზავნილი კითხვა');
  });
});

describe('the stop line reaches the thread', () => {
  it('is written once, naming the goal and the asks it cancelled', async () => {
    mockCancel.mockResolvedValue(2);

    await stopGoal('501', task());

    expect(mockSay).toHaveBeenCalledTimes(1);
    const [threadId, userId, role, text] = mockSay.mock.calls[0];
    expect(threadId).toBe(14719);
    expect(userId).toBe(501);
    expect(role).toBe('assistant');
    expect(String(text)).toContain('კარგი ვეტერინარი თბილისში');
    expect(String(text)).toContain('2 გაგზავნილი კითხვა');
  });

  it('says NOTHING the second time the button is pressed', async () => {
    // The tester presses it twice on purpose. Two identical „I stopped it"
    // lines would be row 157 in miniature.
    await stopGoal('501', task({ status: 'closed' }));

    expect(mockSay).not.toHaveBeenCalled();
  });

  it('has nowhere to write it when the goal has no thread', async () => {
    await stopGoal('501', task({ thread_id: null }));

    expect(mockSay).not.toHaveBeenCalled();
  });
});

/**
 * Row 113 — the buttons a stopped goal left on the screen.
 *
 * Read on thread 16798: the stop line was written and the plan's two buttons
 * stayed under it until the page was reloaded. A tap would have approved a plan
 * for a goal that was already closed.
 */
describe('a stop clears the buttons on the live screen', () => {
  it('tells the client to drop them', async () => {
    await stopGoal('501', task());

    expect(mockClear).toHaveBeenCalledWith('501', 14719);
  });

  it('clears them on the SECOND press too, when nothing else is written', async () => {
    // The second press writes no line — but if the first press's event was
    // missed, this is the owner's only other chance to be rid of them.
    await stopGoal('501', task({ status: 'closed' }));

    expect(mockSay).not.toHaveBeenCalled();
    expect(mockClear).toHaveBeenCalledWith('501', 14719);
  });

  it('has no screen to clear when the goal has no thread', async () => {
    await stopGoal('501', task({ thread_id: null }));

    expect(mockClear).not.toHaveBeenCalled();
  });
});

/**
 * Row 113 — the P0 of 17 September, from the button's side.
 *
 * The seat asked me to check this route for the fault the typed one had. It
 * never had it: keyed on the thread, it cannot see another goal. What it HAD is
 * the other half — it asked for the OPEN goal, so a paused goal answered
 * „nothing to stop", and a paused goal's chat shows no stop button either. That
 * is how the owner was left with only the typed line, which was the dangerous
 * one.
 */
describe('a PAUSED goal can still be stopped from its own thread', () => {
  it('stops it', async () => {
    mockGetThread.mockResolvedValue({ id: 16842 } as Thread);
    mockOpenTask.mockResolvedValue(task({ id: 4756, status: 'paused', thread_id: 16842 }));

    expect(await stopGoalOnThread('501', 16842)).toMatchObject({ stopped: true, goal_id: 4756 });
    expect(mockUpdate).toHaveBeenCalledWith('501', 4756, 'closed', 'stopped_by_user', 'stopped');
  });

  it('but a CLOSED one is nothing to stop, and writes no second line', async () => {
    mockGetThread.mockResolvedValue({ id: 16842 } as Thread);
    mockOpenTask.mockResolvedValue(task({ id: 4756, status: 'closed', thread_id: 16842 }));

    expect(await stopGoalOnThread('501', 16842)).toEqual(NOTHING_TO_STOP);
    expect(mockSay).not.toHaveBeenCalled();
  });
});

/**
 * The founder's ruling of 17 September, the half he called the worse one: „the
 * card must go inert the moment its goal is stopped; today a stopped goal's
 * plan can still be approved, and approving it would start writing to real
 * people."
 *
 * The live event was never enough. The labels are stored on the message row,
 * so a reload renders them again and a second device never saw the event at
 * all — thread 16906 showed the approve button alive on a plan whose goal had
 * already been stopped.
 */
describe('a stop takes the buttons off the stored rows, not only the screen', () => {
  it('clears them on the thread it stopped', async () => {
    await stopGoal('501', task());

    expect(mockClearStored).toHaveBeenCalledWith(14719);
  });

  it('clears them on the SECOND press too, when no line is written', async () => {
    // The press that matters most: the first event may have been missed, and
    // the stored labels are what a reload renders.
    await stopGoal('501', task({ status: 'closed' }));

    expect(mockSay).not.toHaveBeenCalled();
    expect(mockClearStored).toHaveBeenCalledWith(14719);
  });

  it('has nothing to clear when the goal has no thread', async () => {
    await stopGoal('501', task({ thread_id: null }));

    expect(mockClearStored).not.toHaveBeenCalled();
  });

  it('still stops the goal when the buttons cannot be cleared', async () => {
    // A goal that stopped and failed to tidy its buttons is better than a stop
    // that fails.
    mockClearStored.mockRejectedValue(new Error('db down'));

    expect(await stopGoal('501', task())).toMatchObject({ stopped: true, goal_id: 2872 });
    expect(mockUpdate).toHaveBeenCalled();
  });
});

/**
 * The seat's #4061 (h): „everything the SERVER writes — stop confirmations,
 * plan cards, web blocks, button labels — is Georgian in an English thread."
 *
 * The model's own replies hold their language in both directions. The fixed
 * strings never did, because nothing handed them one.
 */
describe('the stop line follows the conversation’s language', () => {
  it('writes English in an English thread, asks and all', () => {
    expect(stoppedLine('a wedding photographer', 0, 'en')).toBe(
      'Stopped: a wedding photographer. Nothing further will be sent.',
    );
    expect(stoppedLine('X', 1, 'en')).toContain('the one question already sent');
    expect(stoppedLine('X', 3, 'en')).toContain('the 3 questions already sent');
  });

  it('still counts the people who were told, in every language', () => {
    for (const lang of ['ka', 'en', 'ru', 'es'] as const) {
      expect(stoppedLine('X', 2, lang)).toMatch(/2/);
      expect(stoppedLine('X', 0, lang)).not.toMatch(/\b2\b/);
    }
  });

  it('defaults to Georgian when the caller cannot say', () => {
    // A wrong-language line is a blemish; a missing stop line is row 113.
    expect(stoppedLine('X', 0)).toBe(stoppedLine('X', 0, 'ka'));
  });

  it('carries the language into the thread and its caption', async () => {
    await stopGoal('501', task(), 'en');

    expect(String(mockSay.mock.calls[0][3])).toContain('Stopped:');
    expect(mockThread).toHaveBeenCalledWith('501', 14719, 'done', { statusLine: 'Stopped' });
  });

  it('answers „nothing to stop" in the owner’s language too', () => {
    expect(NOTHING_TO_STOP_LINE.en).toBe('There is no goal to stop in this conversation.');
    expect(alreadyStoppedLine('My goal', 'en')).toContain('is already stopped');
    expect(alreadyStoppedLine('ჩემი მიზანი', 'ka')).toContain('უკვე შეჩერებულია');
  });
});

/** #2344 (the tester's run 4, 42183): a run the button withheld ended on „working", then „failed". */
describe('a run the Stop button withheld', () => {
  it('is settled as an ordinary finish when nothing else settled it', () => {
    const { readFileSync } = jest.requireActual<typeof import('fs')>('fs');
    const { join } = jest.requireActual<typeof import('path')>('path');
    const route = readFileSync(
      join(__dirname, '..', '..', 'api', 'routes', 'threads.routes.ts'),
      'utf8',
    );
    const dropped = route.slice(
      route.indexOf('if (result.stopped === true || runWasStopped(threadId, runId)) {'),
    );
    const end = dropped.indexOf('        return;\n      }');
    expect(dropped.slice(0, end)).toContain("if (after?.status === 'working') {");
    expect(dropped.slice(0, end)).toContain(
      "setThreadStatus(userId, threadId, 'done', { statusLine: null })",
    );
  });
});

/** #2344 (the tester's run 5, 42219): search lines up to 40 s after Stop. */
describe('a stopped run', () => {
  it('captions no more tools and does not put the thread back to working', () => {
    const { readFileSync } = jest.requireActual<typeof import('fs')>('fs');
    const { join } = jest.requireActual<typeof import('path')>('path');
    const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');
    const fn = chat.slice(chat.indexOf('async function processToolBlocks('));
    expect(fn).toContain('const shown = !runWasStopped(threadId, runId);');
    expect(fn).toContain('if (progressMsg && shown) {');
    expect(fn).toContain('const stage = ownerAbsent || !shown ? null');
  });
});

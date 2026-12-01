import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * The tester's thermos goal, 17 Nov: her answer to the plan („I want to go
 * through people I know") was searched on the web as a new request, and five
 * names from those results were looked up in her contacts.
 *
 * Misho, 1 Dec: „if I ask you to search again, in the same conversation, always
 * give me two answers, the short and the long". A line in a goal's conversation
 * is searched again only when it asks for a search (searchIntent reads it), and
 * its long answer goes to that goal.
 */
describe('a line in a conversation whose goal is open', () => {
  const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');

  it('is searched again only when it asks for a search, and starts no web answer', () => {
    expect(chat).toContain(
      'const followUpGoal = autoGoalId === null ? await goalOfAFollowUp(threadId) : null;',
    );
    expect(chat).toContain(
      ': startOpeningSearches(userId, requestLine, runId, threadId, null, followUpGoal);',
    );
    // With no goal of the run's own, the opening asks first; in a goal's conversation, strictly.
    expect(chat).toContain('? searchAskedAgain(userId, goalText, runId, threadId)');
    expect(chat).toContain(': webIsWanted(userId, goalText, runId, threadId);');
    expect(chat).toContain('!ownerAbsent && !followUp && worldAnswerIsDue(');
  });

  it('is a follow-up only when the goal is open and already answered', () => {
    expect(chat).toContain('if (goal === null) return null;');
    expect(chat).toContain("WHERE thread_id = $1 AND role = 'assistant'");
    expect(chat).toContain('return answered.rows[0]?.answered === true ? goal.id : null;');
  });

  it('searches as a new request when the goal cannot be read', () => {
    expect(chat).toMatch(/goal not read:[\s\S]{0,80}return null;/u);
  });

  it('gives the long answer to the conversation’s goal when the run opens none', () => {
    expect(chat).toContain(
      'const taskId = opening.taskId ?? (opening.runEnded ? opening.goalOfThread : null);',
    );
    expect(chat).toMatch(/opening\.runEnded = true;\s*\/\/[^\n]*\n\s*researchWhenReady\(runId\);/u);
  });
});

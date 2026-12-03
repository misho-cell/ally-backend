import { readFileSync } from 'fs';
import { join } from 'path';
import { searchTextWith } from '../chat.service';

/**
 * Ops, 3 Dec (thread 75737): „no, search for it yourself" in a goal's
 * conversation was searched as it stood, and every level found nothing.
 */
describe('a search asked again in a goal’s conversation searches the goal', () => {
  it('puts the goal’s subject before the line', () => {
    expect(searchTextWith('CTO with Data Science experience', 'no, search yourself')).toBe(
      'CTO with Data Science experience. no, search yourself',
    );
  });

  it('keeps the line as it is when there is no subject', () => {
    expect(searchTextWith(null, 'a plumber in Tbilisi')).toBe('a plumber in Tbilisi');
    expect(searchTextWith('  ', 'a plumber')).toBe('a plumber');
  });

  it('the search and the research’s judges read the same text, only for a goal’s follow-up', () => {
    const chat = readFileSync(join(__dirname, '..', 'chat.service.ts'), 'utf8');
    expect(chat).toContain(
      'const searched = await withGoalSubject(goalText, taskId === null ? goalOfThread : null);',
    );
    expect(chat).toContain('runOpenings.set(runId, { ...opening, ownerLine: searched });');
    expect(chat).toContain(
      'return runOpeningSearches(userId, searched, runId, threadId, taskId !== null);',
    );
  });
});

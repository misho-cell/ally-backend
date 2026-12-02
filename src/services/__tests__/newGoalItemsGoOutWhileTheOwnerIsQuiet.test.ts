const mockGoals = jest.fn();
const mockPending = jest.fn();
jest.mock('../pendingUpdates.service', () => ({
  NEW_UPDATES_FROM: new Date('2026-12-02T10:00:00Z'),
  goalsWithNewDueUpdates: (...a: unknown[]) => mockGoals(...a),
  getPendingUpdates: (...a: unknown[]) => mockPending(...a),
}));
jest.mock('../debrief.service', () => ({
  filterStaleDebriefs: async (_u: string, rows: unknown[]) => rows,
}));
const mockPush = jest.fn();
jest.mock('../notification.service', () => ({
  sendPushNotification: (...a: unknown[]) => mockPush(...a),
}));
jest.mock('../threads.service', () => ({ threadLanguage: async () => 'ka' }));
const mockWhatsapp = jest.fn();
const mockTakeCards = jest.fn();
jest.mock('../whatsappReplies.service', () => ({
  sendGoalNewsToWhatsapp: (...a: unknown[]) => mockWhatsapp(...a),
  takeNewsCards: (...a: unknown[]) => mockTakeCards(...a),
}));
const mockDeliver = jest.fn();
jest.mock('../chat.service', () => ({
  deliverPendingMessages: (...a: unknown[]) => mockDeliver(...a),
}));

import { readFileSync } from 'fs';
import { join } from 'path';
import { pushPreview, sendNewUpdatesWhileQuiet } from '../newUpdatesWhileQuiet';
import { OWNER_TALK_QUIET_MINUTES } from '../ownerTalkingElsewhere';

const GOAL = { user_id: '7', task_id: 41, thread_id: 900, title: 'იუსტიციის სახლი' };

/**
 * Misho, 2 Dec: „only the new ones, when I am not using the chat; from now on,
 * remind me of what comes; not the old ones".
 */
describe('new goal items go out by themselves while the owner is quiet', () => {
  beforeEach(() => {
    [mockGoals, mockPending, mockPush, mockWhatsapp, mockTakeCards, mockDeliver].forEach((m) =>
      m.mockReset(),
    );
    mockPush.mockResolvedValue(undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('asks only for goals whose owner is quiet, and only items made from the start date', async () => {
    mockGoals.mockResolvedValueOnce([GOAL]);
    mockPending.mockResolvedValueOnce([{ id: 1, task_id: 41, kind: 'debrief', payload: {} }]);
    mockDeliver.mockResolvedValueOnce(['ირაკლის კითხვას სამი დღეა პასუხი არ აქვს.']);
    expect(await sendNewUpdatesWhileQuiet()).toBe(1);
    expect(mockGoals).toHaveBeenCalledWith(
      new Date('2026-12-02T10:00:00Z'),
      OWNER_TALK_QUIET_MINUTES,
    );
    expect(mockPending).toHaveBeenCalledWith('7', {
      taskId: 41,
      createdFrom: new Date('2026-12-02T10:00:00Z'),
    });
    expect(mockDeliver.mock.calls[0][1]).toBe(900);
    expect(mockPush.mock.calls[0][1]).toEqual(expect.objectContaining({ url: '/chat/900' }));
    expect(mockTakeCards).toHaveBeenCalledWith(7, 900);
    expect(mockWhatsapp).toHaveBeenCalledWith(
      7,
      900,
      'ირაკლის კითხვას სამი დღეა პასუხი არ აქვს.',
      'იუსტიციის სახლი',
    );
  });

  it('sends nothing when the goal has nothing new, and keeps going after one fails', async () => {
    mockGoals.mockResolvedValueOnce([GOAL, { ...GOAL, task_id: 42 }]);
    mockPending.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('timeout'));
    expect(await sendNewUpdatesWhileQuiet()).toBe(0);
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    mockGoals.mockRejectedValueOnce(new Error('down'));
    expect(await sendNewUpdatesWhileQuiet()).toBe(0);
  });

  it('the lock screen gets the first item, cut short', () => {
    expect(pushPreview(['  a\n b ', 'c'])).toBe('a b');
    expect(pushPreview(['x'.repeat(200)])).toHaveLength(120);
    expect(pushPreview([])).toBe('');
  });

  it('runs on the engine’s tick, which keeps the quiet hours', () => {
    const engine = readFileSync(join(__dirname, '..', 'taskEngine.service.ts'), 'utf8');
    expect(engine).toMatch(
      /if \(ownRunsWait\(\)\) return;\s*\/\/[^\n]*\n\s*await sendNewUpdatesWhileQuiet\(\);/u,
    );
  });

  it('the finder never takes weekly summaries, and reads only owners quiet that long', () => {
    const source = readFileSync(join(__dirname, '..', 'pendingUpdates.service.ts'), 'utf8');
    expect(source).toContain('p.created_at >= $1');
    expect(source).toContain('[createdFrom, UNSPENT_KINDS, quietMinutes, GOALS_PER_QUIET_SWEEP]');
    expect(source).toContain("export const NEW_UPDATES_FROM = new Date('2026-12-02T10:00:00Z');");
  });
});

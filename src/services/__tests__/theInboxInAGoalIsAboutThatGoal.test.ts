import { goalsWaitingToShow } from '../chat.service';

/** Lika's test, 30 Nov: „show me Salome's message" in one goal listed ten other goals. */
describe('the goals waiting on the owner, from the inbox', () => {
  const goals = [{ task_id: 1 }, { task_id: 2 }, { task_id: 3 }];

  it("shows only this conversation's own goal inside a goal's conversation", () => {
    expect(goalsWaitingToShow(goals, 2)).toEqual([{ task_id: 2 }]);
    expect(goalsWaitingToShow(goals, 9)).toEqual([]);
  });

  it('shows every one anywhere else', () => {
    expect(goalsWaitingToShow(goals, null)).toEqual(goals);
  });
});

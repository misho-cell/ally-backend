/**
 * Misho, 28 Nov: goal news in WhatsApp came under „20 კომპანია", the line he had
 * typed under the depth card, which had become the conversation's title. The
 * news carries the goal's own name.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { labelToShow, LABEL_RESTATED_AFTER_MS } from '../whatsappReplies.service';

describe('goal news in WhatsApp', () => {
  const engine = readFileSync(join(__dirname, '..', 'taskEngine.service.ts'), 'utf8');

  it("is labelled with the goal's name, not the conversation's title", () => {
    const sent = engine.indexOf('void sendGoalNewsToWhatsapp(');
    expect(sent).toBeGreaterThan(-1);
    const call = engine.slice(sent, engine.indexOf(');', sent));
    expect(call).toContain('task.title');
    expect(call).not.toContain('thread.title');
  });
});

/** Misho, 30 Nov: the goal's name on every one of five answers in three minutes. */
describe('the goal name in WhatsApp', () => {
  const USER_ID = 990_001;
  const T0 = 1_000_000;

  it('is said once, not again on the next answers about the same goal', () => {
    expect(labelToShow(USER_ID, 'ოფისი', T0)).toBe('ოფისი');
    expect(labelToShow(USER_ID, 'ოფისი', T0 + 60_000)).toBeUndefined();
  });

  it('is said again when the goal changes, or after a long pause', () => {
    expect(labelToShow(USER_ID, 'ექიმი', T0 + 120_000)).toBe('ექიმი');
    expect(labelToShow(USER_ID, 'ექიმი', T0 + 120_000 + LABEL_RESTATED_AFTER_MS)).toBe('ექიმი');
  });
});

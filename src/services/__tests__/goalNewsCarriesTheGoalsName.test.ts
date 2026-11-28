/**
 * Misho, 28 Nov: goal news in WhatsApp came under „20 კომპანია", the line he had
 * typed under the depth card, which had become the conversation's title. The
 * news carries the goal's own name.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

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
